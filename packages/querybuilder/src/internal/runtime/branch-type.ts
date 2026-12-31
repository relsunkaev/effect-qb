import * as Schema from "effect/Schema"
import { isArray, isDomain } from "../datatypes/guards.js"
import { runtimeTag } from "./value-validation.js"
import { flattenSelection } from "../projections.js"
import type * as QueryAst from "../query/ast.js"
import { getAst, type Plan } from "../query/plan.js"
import * as Expression from "../scalar.js"

interface Branch {
  readonly dbType: Expression.DbType.Any
  readonly runtimeSchema?: Schema.Top | undefined
  readonly driverValueMapping?: Expression.DriverValueMapping | undefined
  readonly nullability: Expression.Nullability
}

type BranchDb = Expression.DbType.Any & { readonly element?: BranchDb; readonly base?: BranchDb }

// array_agg stores the column mapping on its element. Retain only mappings
// shared at the same depth, without changing the inputs used by other fields.
const commonDb = (db: BranchDb, types: readonly (BranchDb | undefined)[]): BranchDb => {
  let result = db
  if (db.driverValueMapping && types.some(type => type?.driverValueMapping !== db.driverValueMapping)) {
    const { driverValueMapping, ...rest } = db
    result = rest
  }
  for (const key of ["element", "base"] as const) {
    const child = db[key]
    if (!child) continue
    const shared = commonDb(child, types.map(type => type?.[key]))
    if (shared !== child) result = { ...result, [key]: shared }
  }
  return result
}

// SQL returns a single value without identifying the branch that produced it.
// Share a mapping only if every possible non-null result uses the same one.
export const commonBranchType = (values: readonly Branch[], fallback: Branch, promoted?: Expression.DbType.Any) => {
  const results = values.filter(state => state.nullability !== "always")
  const first = results[0] ?? fallback
  const { driverValueMapping } = first
  const dbType = commonDb(promoted ?? first.dbType, results.map(state => state.dbType))
  const shared = driverValueMapping && results.every(state =>
    state.driverValueMapping === driverValueMapping && !changesRepresentation(state.dbType, dbType))
  return { dbType, driverValueMapping: shared ? driverValueMapping : undefined }
}

// The promoted SQL type can change the driver's representation (int8 to
// float8, for example). Never run the old decoder against such a value.
export const changesRepresentation = (input: BranchDb, output: BranchDb): boolean => {
  if (input === output || input.family === "null") return false
  if (isDomain(input)) return changesRepresentation(input.base, output)
  if (isDomain(output)) return changesRepresentation(input, output.base)
  if (isArray(input) && isArray(output)) return changesRepresentation(input.element, output.element)
  return runtimeTag(input) !== runtimeTag(output)
}

// VALUES, UNNEST and set operations expose one column for multiple inputs.
// Keep their explicit codecs only if each non-null input supplied one.
export const sourceType = (values: readonly Branch[], promoted?: Expression.DbType.Any): Branch => {
  const schemas = new Set(values.filter(value => value.nullability !== "always")
    .map(value => promoted && changesRepresentation(value.dbType, promoted) ? undefined : value.runtimeSchema))
  const codecs = schemas.has(undefined) ? [] : [...schemas] as Schema.Top[]
  return {
    ...commonBranchType(values, values[0]!, promoted),
    runtimeSchema: codecs.length > 1 ? Schema.Union(codecs) : codecs[0],
    nullability: !schemas.size ? "always" : values.some(value => value.nullability !== "never") ? "maybe" : "never"
  }
}

type Statement = QueryAst.Ast<unknown, string, QueryAst.QueryStatement>

/** INTERSECT and EXCEPT filter the left operand. Only UNION adds result shapes. */
export const setOperands = (ast: Statement): readonly Plan.Any[] | undefined =>
  ast.kind === "set" && ast.setBase ? [
    ast.setBase as Plan.Any,
    ...(ast.setOperations ?? []).flatMap(op => op.kind === "union" ? [op.query as Plan.Any] : [])
  ] : undefined

// Every consumer of set result metadata must see columns in the same order
// as the renderer. INTERSECT and EXCEPT do not supply application rows.
export const orderSetColumns = <A>(ast: Statement, branches: readonly (readonly A[])[]): readonly (readonly A[])[] => {
  let index = 0
  const ordered = [branches[0]!]
  for (const operation of ast.setOperations ?? []) {
    if (operation.kind !== "union") continue
    const branch = branches[++index]!
    ordered.push(operation.order?.map(i => branch[i]!) ?? branch)
  }
  return ordered
}

// A compound query has one SQL result column per position. Rendering and
// decoding must use exactly the same mapping, including for nested operands.
const setTypes = new WeakMap<Statement, readonly Branch[]>()
export const resultTypes = (ast: Statement): readonly Branch[] => {
  const cached = setTypes.get(ast)
  if (cached) return cached
  const operands = setOperands(ast)
  if (!operands) return flattenSelection(ast.select as Record<string, unknown>).map(field => field.expression[Expression.TypeId])
  const branches = orderSetColumns(ast, operands.map(plan => resultTypes(getAst(plan))))
  const promoted = ast.setOperations?.at(-1)?.types
  const types = branches[0]!.map((_, index) => sourceType(branches.map(columns => columns[index]!), promoted?.[index]))
  setTypes.set(ast, types)
  return types
}
