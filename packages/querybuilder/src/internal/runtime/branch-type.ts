import * as Schema from "effect/Schema"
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
export const commonBranchType = (values: readonly Branch[], fallback: Branch) => {
  const results = values.filter(state => state.nullability !== "always")
  const first = results[0] ?? fallback
  const { driverValueMapping } = first
  const dbType = commonDb(first.dbType, results.map(state => state.dbType))
  return { dbType, driverValueMapping: results.every(state => state.driverValueMapping === driverValueMapping)
    ? driverValueMapping : undefined }
}

// VALUES, UNNEST and set operations expose one column for multiple inputs.
// Keep their explicit codecs only if each non-null input supplied one.
export const sourceType = (values: readonly Branch[]): Branch => {
  const schemas = new Set(values.filter(value => value.nullability !== "always").map(value => value.runtimeSchema))
  const codecs = schemas.has(undefined) ? [] : [...schemas] as Schema.Top[]
  return {
    ...commonBranchType(values, values[0]!),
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

// A compound query has one SQL result column per position. Rendering and
// decoding must use exactly the same mapping, including for nested operands.
const setTypes = new WeakMap<Statement, readonly Branch[]>()
export const resultTypes = (ast: Statement): readonly Branch[] => {
  const cached = setTypes.get(ast)
  if (cached) return cached
  const operands = setOperands(ast)
  if (!operands) return flattenSelection(ast.select as Record<string, unknown>).map(field => field.expression[Expression.TypeId])
  const branches = operands.map(plan => resultTypes(getAst(plan)))
  const types = branches[0]!.map((_, index) => sourceType(branches.map(columns => columns[index]!)))
  setTypes.set(ast, types)
  return types
}
