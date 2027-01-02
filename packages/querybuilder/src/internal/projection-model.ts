import * as Schema from "effect/Schema"

import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import { resolveImplicationScope, type ImplicationScope } from "./implication-runtime.js"
import { jsonMergeOperandNullability } from "./json/merge.js"
import { isExpression } from "./json/path-operation.js"
import type { StoredOf } from "./json/storage.js"
import type { PredicateFormula } from "./predicate/formula.js"
import { assumeFormulaTrue, nullTestFormula, hideBindings, predicateKeyOfExpression, sourceNameOfKey, trueFormula } from "./predicate/runtime.js"
import { hasPresence } from "./presence.js"
import { cachedResult, columnResultSchema, singleLiteralCheck, nullableType } from "./result-schema.js"
import { flattenSelection, sameProjection, validateProjections, type FlattenedProjection, type Projection } from "./projections.js"
import { inspectExpression } from "./query/inspect-expression.js"
import * as Query from "./query/plan.js"
import type { rowBounds } from "./query/row-count.js"
import type { CompiledProjection } from "./row-decoder.js"
import type { SqlFeature } from "./query/requirements.js"
import * as RowSet from "./row-set.js"
import { changesRepresentation, orderSetColumns, resultTypes, setOperands } from "./runtime/branch-type.js"
import { isJsonDbType } from "./runtime/driver-value-mapping.js"
import { primitiveTag } from "./runtime/value.js"
import { expressionRuntimeSchema, runtimeSchemaForDbType } from "./runtime/schema.js"

/** Logical source of a result column. Column references retain their SQL binding name. */
export type ProjectionOrigin =
  | { readonly kind: "column"; readonly tableName: string; readonly columnName: string }
  | { readonly kind: "expression"; readonly operation: string }

/** SQL bindings and features of the selected expressions, excluding unrelated clauses. */
export interface ProjectionMetadata {
  readonly dependencies: readonly string[]
  readonly requirements: readonly SqlFeature[]
  readonly extensions: readonly string[]
}

/** Stored value before decoding, including any SQL nullability on the expression. */
export type EncodedOf<Value extends Expression.Any> = StoredOf<Value>
/** Application value before narrowing or null extension by an enclosing query. */
export type DecodedOf<Value extends Expression.Any> = Query.ExpressionOutput<Value, {}>

/** The codec maps normalized database values to application values. */
export interface ExpressionMetadata<Value extends Expression.Any = Expression.Any> extends ProjectionMetadata {
  readonly codec: Schema.Top
  /** Type-side validation, including the predicates that narrowed this projection. */
  readonly resultSchema: Expression.Any extends Value ? Schema.Top : Schema.Codec<DecodedOf<Value>>
  readonly dbType: Expression.DbTypeOf<Value>
  readonly driverValueMapping?: Expression.DriverValueMapping | undefined
  readonly nullability: Expression.Any extends Value ? Expression.Nullability : Query.EffectiveNullability<Value, {}>
  readonly dialect: Value[typeof Expression.TypeId]["dialect"]
  readonly kind: Expression.KindOf<Value>
  readonly origin: ProjectionOrigin
}

/** A bound selection leaf after resolving this plan's join and predicate facts. */
export interface ProjectionColumn extends Projection, ExpressionMetadata {}

const astOf = (expression: Expression.Any): ExpressionAst.Any =>
  (expression as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]

export interface ProjectionScope extends ImplicationScope {
  readonly window?: ProjectionScope | undefined
  readonly parent?: {
    readonly scope: ProjectionScope
    readonly local: Readonly<Record<string, RowSet.Source>>
  } | undefined
  readonly nullabilityOf: (value: Expression.Any) => Expression.Nullability
  readonly branches: (ast: ExpressionAst.CaseNode) => readonly CaseResult[]
  readonly source: (value: Expression.Any, operand?: Query.Plan.Any) => ProjectionColumn | undefined
  readonly aggregate: (value: Expression.Any) => ProjectionScope
}
interface CaseResult {
  readonly expression: Expression.Any
  readonly context: ProjectionScope
}

// A CASE branch has its own join and predicate facts. Use the same reachable
// branches for the driver codec, effective nullability and decoded row schema.
export const projectionScope = (
  available: Readonly<Record<string, RowSet.Source>>,
  assumptions: PredicateFormula,
  window?: ProjectionScope,
  parent?: ProjectionScope["parent"]
): ProjectionScope => {
  let cases: Map<ExpressionAst.CaseNode, readonly CaseResult[]> | undefined
  let correlated: Map<Query.Plan.Any, readonly ProjectionColumn[]> | undefined
  const scope: ProjectionScope = {
    ...resolveImplicationScope(available, assumptions),
    window,
    parent,
    nullabilityOf: (value) => effectiveNullability(value, scope),
    source: (value, operand) => {
      const ast = astOf(value)
      const source = operand ? { plan: operand, index: 0 }
        : ast?.kind === "scalarSubquery" ? { plan: ast.plan, index: 0 } : inherited.get(value[Expression.TypeId])
      if (!source) return
      const { plan, index } = source
      const required = Query.currentRequiredList(plan[RowSet.TypeId].required)
      if (!required.length) return projectionColumns(plan)[index]
      // Only a local alias shadowing an actual dependency of this LATERAL
      // forces us to resolve its columns outside the intervening SELECT.
      if (ast.kind === "column") {
        for (let p = parent; p && !Object.hasOwn(p.local, ast.tableName); p = p.scope.parent) {
          const { local } = p
          if (required.some(name => Object.hasOwn(local, name))) return p.scope.source(value)
        }
      }
      const cached = correlated?.get(plan)
      if (cached) return cached[index]
      // Both the outer WHERE and the ON conditions implied by a present row
      // refer to the original bindings, never to a reused alias.
      const local = plan[RowSet.TypeId].available
      const bindings = { ...available, ...local }
      let outer = scope.assumptions
      if (Object.keys(local).some(name => Object.hasOwn(available, name))) {
        outer = hideBindings(outer, local)
        for (const [name, source] of Object.entries(available)) {
          if (source._presentFormula && !Object.hasOwn(local, name)) {
            bindings[name] = { ...source, _presentFormula: hideBindings(source._presentFormula, local) }
          }
        }
      }
      const combined = assumeFormulaTrue(outer, Query.getQueryState(plan).assumptions)
      const child = projectionScope(bindings, combined, undefined, { scope, local })
      const columns = describeColumns(plan, child)
      correlated ??= new Map()
      correlated.set(plan, columns)
      return columns[index]
    },
    aggregate: (value) => {
      // ORDER BY and FILTER references count towards aggregate ownership.
      if (parent) {
        const names = Object.keys(value[Expression.TypeId].dependencies)
        if (names.length && names.every(name => !Object.hasOwn(parent.local, name))) return parent.scope.aggregate(value)
      }
      return window ?? scope
    },
    branches: (ast) => {
      const cached = cases?.get(ast)
      if (cached) return cached
      const results = ast.results(ast, scope.assumptions, scope.nullabilityOf).map((branch) => ({
        expression: branch.expression,
        context: projectionScope(available, branch.assumptions, window ?? scope, parent)
      }))
      cases ??= new Map()
      cases.set(ast, results)
      return results
    }
  }
  return scope
}

// An alternative can be chosen per row. Only identical modes give a guarantee.
const alternativeNullability = (modes: readonly Expression.Nullability[]) =>
  modes.every(mode => mode === modes[0]) ? modes[0]! : "maybe"

// SQL scalar subqueries yield NULL on an empty result.
export const scalarMode = ([min, max]: ReturnType<typeof rowBounds>, input: Expression.Nullability): Expression.Nullability => {
  return !max || input === "always" ? "always" : min ? input : "maybe"
}

/** Mirrors expression nullability after the join and predicate facts of this scope. */
const effectiveNullability = (
  expression: Expression.Any,
  scope: ProjectionScope
): Expression.Nullability => {
  const { nullability: base, dialect, dependencies, dbType } = expression[Expression.TypeId]
  const ast = astOf(expression)
  let nullability = ast.kind === "column" ? scope.source(expression)?.nullability ?? base : base
  const resolve = scope.nullabilityOf
  if (ast.kind === "customSql" && "resultNullability" in ast && "arguments" in ast && Array.isArray(ast.arguments)) {
    return ast.resultNullability === "propagate"
      ? ast.arguments.reduce((n: Expression.Nullability, arg: Expression.Any) =>
        Query.mergeNullabilityRuntime(n, resolve(arg)), "never")
      : nullability
  }
  switch (ast.kind) {
    case "jsonMerge":
    case "jsonConcat":
      if ((dialect === "postgres" || dialect === "mysql" || dialect === "sqlite") &&
        ast.left !== undefined && ast.right !== undefined) {
        return Query.mergeNullabilityRuntime(
          jsonMergeOperandNullability(dialect, ast.left, resolve),
          jsonMergeOperandNullability(dialect, ast.right, resolve)
        )
      }
      break
    case "isNull":
    case "isNotNull":
    case "isDistinctFrom":
    case "isNotDistinctFrom":
    case "count":
    case "exists":
    case "jsonBuildObject":
    case "jsonBuildArray":
      return "never"
    case "jsonHasKey":
    case "jsonKeyExists":
    case "jsonHasAnyKeys":
    case "jsonHasAllKeys":
    case "jsonPathExists":
      if (ast.kind === "jsonPathExists" && ast.base && isExpression(ast.query)) {
        return Query.mergeNullabilityRuntime(resolve(ast.base), resolve(ast.query))
      }
      if (ast.base) return resolve(ast.base)
      break
    case "jsonToJson":
    case "jsonToJsonb": {
      // PostgreSQL converts a missing column to SQL NULL. MySQL and SQLite
      // produce JSON null. Portable expressions can represent either result.
      const target = dbType.dialect
      if (target === "mysql" || target === "sqlite") return "never"
      const input = jsonMergeOperandNullability("postgres", expression, resolve)
      return target === "standard" && input === "always" ? "maybe" : input
    }
    case "jsonTypeOf": {
      // A native inspector fixes the engine even for a portable conversion.
      const input = astOf(ast.value!)
      if ((dbType.dialect === "mysql" || dbType.dialect === "sqlite") &&
        (input.kind === "jsonToJson" || input.kind === "jsonToJsonb")) return "never"
      return resolve(ast.value!)
    }
    case "jsonStripNulls":
      return resolve(ast.value!)
    case "jsonLength":
    case "jsonKeys":
      if (ast.value) nullability = Query.mergeNullabilityRuntime(nullability, resolve(ast.value))
      break
    case "jsonSet":
    case "jsonInsert":
      // PostgreSQL propagates SQL NULL in both arguments. The renderer
      // encodes a literal null as a JSON value.
      if (dbType.dialect === "postgres") {
        const next = ast.kind === "jsonSet" ? ast.newValue! : ast.insert!
        return Query.mergeNullabilityRuntime(resolve(ast.base!), jsonMergeOperandNullability("postgres", next, resolve))
      }
      break
    case "upper":
    case "lower":
    case "abs":
    case "negate":
    case "round":
    case "collate":
    case "cast":
    case "not":
      return resolve(ast.value)
    case "coalesce": {
      const inputs = ast.values.map(resolve)
      return inputs.includes("never") ? "never" : inputs.includes("maybe") ? "maybe" : "always"
    }
    case "concat":
      return ast.values.reduce<Expression.Nullability>((acc, value) =>
        Query.mergeNullabilityRuntime(acc, resolve(value)), "never")
    case "in":
    case "notIn":
    case "between":
    case "and":
    case "or": {
      // A matching candidate or a false bound can decide the result even
      // when another candidate or bound is NULL.
      const inputs = ast.values.map(resolve)
      if (ast.kind !== "and" && ast.kind !== "or" && inputs[0] === "always") return "always"
      return alternativeNullability(inputs)
    }
    case "window":
      if ((ast.function === "lag" || ast.function === "lead") && ast.value) {
        const offset = ast.offset && astOf(ast.offset)
        if (offset?.kind === "literal" && offset.value === 0) return resolve(ast.value)
        return ast.defaultValue && ast.defaultValue[Expression.TypeId].runtime != null &&
          (scope.window ?? scope).nullabilityOf(ast.value) === "never" ? "never" : "maybe"
      }
      if ((ast.function === "firstValue" || ast.function === "lastValue") &&
        ast.value && nullability === "never" && (scope.window ?? scope).nullabilityOf(ast.value) !== "never") return "maybe"
      return nullability
    case "min":
    case "max":
    case "sum":
    case "avg":
      return nullability
    case "inSubquery":
    case "comparisonAny":
    case "comparisonAll": {
      const right = scope.source(expression, ast.plan)?.nullability ?? "maybe"
      // Even a NULL operand yields a boolean against an empty set.
      if (!ast.rowBounds(ast.plan)[1]) return "never"
      return resolve(ast.left) === "never" && right === "never" ? "never" : "maybe"
    }
    case "scalarSubquery":
      return scalarMode(ast.rowBounds(ast.plan), scope.source(expression)?.nullability ?? "maybe")
    case "case": {
      const modes = scope.branches(ast).map(({ expression, context }) => context.nullabilityOf(expression))
      return alternativeNullability(modes)
    }
    default:
      // The remaining binary operators are strict. Division and modulo
      // can also yield NULL for a zero divisor even with non-NULL inputs.
      if ("left" in ast && "right" in ast && ast.left && ast.right) {
        const inputs = Query.mergeNullabilityRuntime(resolve(ast.left), resolve(ast.right))
        return ast.kind === "divide" || ast.kind === "modulo"
          ? Query.mergeNullabilityRuntime(nullability, inputs)
          : inputs
      }
  }
  if ("base" in ast && ast.base) nullability = Query.mergeNullabilityRuntime(nullability, resolve(ast.base))
  if (nullability === "always") return "always"
  const key = predicateKeyOfExpression(expression)
  if (key !== undefined) {
    if (scope.facts.nullKeys.has(key)) return "always"
    if (scope.facts.nonNullKeys.has(key)) return "never"
  }
  const sources = Object.keys(dependencies)
  // Dependencies track SQL scope. Only direct references are necessarily
  // NULL when a source is missing. Wrappers need their own propagation rule.
  if (sources.some((name) => scope.absentSourceNames.has(name))) return ast.kind === "column" ? "always" : "maybe"
  return sources.some(scope.optional) ? "maybe" : nullability
}

// Rebinding preserves the wire codec and the type-side constraints independently.
// A projection alias reuses its expression state, so look up the state rather than the wrapper.
const inherited = new WeakMap<object, { plan: Query.Plan.Any; index: number }>()
export const inheritProjection = <A extends Expression.Any>(value: A, plan: Query.Plan.Any, index: number): A => {
  inherited.set(value[Expression.TypeId], { plan, index })
  return value
}

export interface PlanProjection {
  readonly checks?: Array<ReturnType<typeof singleLiteralCheck>>
  readonly columns: readonly ProjectionColumn[]
  compiled?: CompiledProjection<unknown>
  application?: ApplicationProjection
}

const projections = new WeakMap<Query.Plan.Any, PlanProjection>()

// Statements without a result have no scope, codecs or query-specific filters
// to resolve. A SELECT can still describe nested empty objects.
export const emptyProjection: PlanProjection = { columns: Object.freeze([]) }
const hasNoResult = (plan: Query.Plan.Any) => {
  const ast = Query.getAst(plan)
  return ast.kind !== "select" && ast.kind !== "set" && !Object.keys(ast.select).length
}

// Mark compound origins once when binding columns. A chain of wide derived
// tables must not re-walk the complete parent plan for every selected field.
const compound = new WeakSet<Query.Plan.Any>()
export const hasSetColumns = (plan: Query.Plan.Any) => compound.has(plan)

export const resultOperands = (plan: Query.Plan.Any) => setOperands(Query.getAst(plan))

export const unionSchema = (schemas: readonly Schema.Top[]): Schema.Top => {
  const options = [...new Set(schemas)]
  return options.length === 1 ? options[0]! : Schema.Union(options)
}

const unique = <A>(values: readonly A[]): readonly A[] => Object.freeze([...new Set(values)])

export const projectionMetadata = (columns: readonly ProjectionColumn[]): ProjectionMetadata =>
  Object.freeze({
    dependencies: unique(columns.flatMap((column) => column.dependencies)),
    requirements: unique(columns.flatMap((column) => column.requirements)),
    extensions: unique(columns.flatMap((column) => column.extensions))
  })

// An arm with a provably absent group never decodes that group's fields.
// Including its NULLs in the codec union would hide a present JSON null.
type ScopedColumn = ProjectionColumn & { readonly unreachable?: boolean }

const promotedColumn = (column: ScopedColumn, target?: Expression.DbType.Any): ScopedColumn => {
  if (!target || !changesRepresentation(column.dbType, target)) return column
  const codec = runtimeSchemaForDbType(target) ?? Schema.Unknown
  const value = Schema.toType(codec)
  const resultSchema = column.nullability === "always" ? Schema.Null
    : column.nullability === "maybe" ? Schema.NullOr(value) : value
  return { ...column, dbType: target, codec, resultSchema }
}

const setColumns = (plan: Query.Plan.Any, operands: readonly (readonly ScopedColumn[])[]): readonly ScopedColumn[] => {
  const ast = Query.getAst(plan)
  const branches = orderSetColumns(ast, operands)
  const types = resultTypes(ast)
  return Object.freeze(branches[0]!.map((first, index) => {
    const { dbType, driverValueMapping } = types[index]!
    const members = branches.map((branch) => promotedColumn(branch[index]!, dbType)).filter(column => !column.unreachable)
    if (!members.length) return first
    const nullability = alternativeNullability(members.map(part => part.nullability))
    let schema: Schema.Top | undefined
    let metadata: ProjectionMetadata | undefined
    return Object.freeze({
      alias: first.alias,
      path: first.path,
      ...(first.presence ? { presence: true as const } : {}),
      codec: unionSchema(members.map((column) => column.codec)),
      get resultSchema() { return schema ??= unionSchema(members.map((column) => column.resultSchema)) },
      dbType, driverValueMapping,
      nullability,
      dialect: first.dialect,
      kind: first.kind,
      get dependencies() { return (metadata ??= projectionMetadata(members)).dependencies },
      get requirements() { return (metadata ??= projectionMetadata(members)).requirements },
      get extensions() { return (metadata ??= projectionMetadata(members)).extensions },
      origin: first.origin
    })
  }))
}

const describe = <Binding extends object>(
  expression: Expression.Any,
  scope: ProjectionScope,
  binding: Binding
): Binding & ExpressionMetadata => {
  const state = expression[Expression.TypeId]
  // Unbound column definitions carry scalar state, but have no SQL reference yet.
  const ast = astOf(expression)
  let schema: Schema.Top | undefined
  let inspection: ReturnType<typeof inspectExpression> | undefined
  const codec = ast ? expressionRuntimeSchema(expression, scope) : state.runtimeSchema ?? runtimeSchemaForDbType(state.dbType)
  const column: Binding & ExpressionMetadata = {
    ...binding,
    codec: codec ?? Schema.Unknown,
    get resultSchema(): Schema.Top {
      if (ast?.kind === "window" && ast.value && (ast.function === "lag" || ast.function === "lead")) {
        const offset = ast.offset && astOf(ast.offset)
        if (offset?.kind === "literal" && offset.value === 0) return schema ??= describe(ast.value, scope, {}).resultSchema
      }
      if (ast?.kind === "case" && !state.runtimeSchema) {
        return schema ??= unionSchema(scope.branches(ast).map((branch) =>
          describe(branch.expression, branch.context, {}).resultSchema
        ))
      }
      return schema ??= columnResultSchema(
        column,
        ast && predicateKeyOfExpression(expression),
        scope.facts,
        column.nullability,
        scope.source(expression)?.resultSchema
      )
    },
    dbType: state.dbType,
    driverValueMapping: state.driverValueMapping,
    nullability: ast ? scope.nullabilityOf(expression) : state.nullability,
    dialect: state.dialect,
    kind: state.kind,
    dependencies: Object.freeze(Object.keys(state.dependencies)),
    get requirements() { return (inspection ??= inspectExpression(expression)).requirements },
    get extensions() { return (inspection ??= inspectExpression(expression)).extensions },
    origin: Object.freeze(ast?.kind === "column"
      ? { kind: "column", tableName: ast.tableName, columnName: ast.columnName }
      : { kind: "expression", operation: ast?.kind ?? "unboundColumn" })
  }
  const bindingSource = inherited.get(state)
  if (bindingSource && hasSetColumns(bindingSource.plan)) inherited.set(column, bindingSource)
  return Object.freeze(column)
}

const descriptions = new WeakMap<Expression.Any, ExpressionMetadata>()

/** Describe a scalar on its own. Use compile(plan).columns for context-sensitive facts. */
export function describeExpression<Value extends Expression.Any>(expression: Value): ExpressionMetadata<Value>
export function describeExpression(expression: Expression.Any): ExpressionMetadata {
  let metadata = descriptions.get(expression)
  if (!metadata) {
    metadata = describe(expression, projectionScope({}, trueFormula()), {})
    descriptions.set(expression, metadata)
  }
  return metadata
}

const scalarColumns = new WeakMap<Expression.Any, ProjectionColumn>()
const optionalColumn = /*#__PURE__*/ cachedResult<ProjectionColumn>(column =>
  Object.freeze({ ...column, nullability: "maybe" as const, resultSchema: nullableType(column.resultSchema) })
)

// Keep cached paths independent of the arrays exposed by the renderer.
const bindingOf = ({ path, alias, presence }: Projection, shared?: readonly FlattenedProjection[]) =>
  ({ path: Object.freeze(shared ? path.slice() : path), alias, ...(presence && { presence }) })

const describeColumns = (
  plan: Query.Plan.Any,
  scope?: ProjectionScope,
  checks?: PlanProjection["checks"],
  fields?: readonly FlattenedProjection[]
): readonly ProjectionColumn[] => {
  const projections = fields ?? flattenSelection(Query.getAst(plan).select as Record<string, unknown>)
  validateProjections(projections, true)
  const available: Readonly<Record<string, RowSet.Source>> = plan[RowSet.TypeId].available
  const where: PredicateFormula = Query.getQueryState(plan).assumptions
  // A single comparison on required sources cannot force or exclude a
  // match in an optional equijoin. Other predicates need full inference.
  const atom = where.kind === "atom" ? where.atom : undefined
  const keys = where.kind === "true" ? [] : atom?.kind === "eq-literal" ? [atom.key]
    : atom?.kind === "strict-comparison" ? atom.keys : undefined
  const simple = checks && keys &&
    Object.values(available).every(({ mode, _presentFormula: on }) => mode === "required"
      ? on?.kind === "true"
      : on?.kind === "atom" && on.atom.kind === "eq-column" &&
        keys.every(key => available[sourceNameOfKey(key)]?.mode === "required"))
  return Object.freeze(projections.map((field, index) => {
    const { path, expression, alias, presence } = field
    const state = expression[Expression.TypeId]
    // Ordinary table columns share their codec and origin across queries.
    // Resolve nullability and predicate filters in this plan's own scope.
    const ast = astOf(expression)
    if (ast?.kind === "column" && !inherited.has(state) && primitiveTag(state.runtimeSchema)) {
      let base = scalarColumns.get(expression)
      if (!base) {
        base = Object.freeze({ ...describeExpression(expression), path: Object.freeze(fields ? path.slice() : path), alias })
        scalarColumns.set(expression, base)
      }
      const key = predicateKeyOfExpression(expression)
      if (simple && base.nullability === "never" && !isJsonDbType(base.dbType)) {
        if (atom?.kind === "eq-literal" && key === atom.key) {
          const check = singleLiteralCheck(atom.value)
          checks[index] = check
          let schema: Schema.Top | undefined
          return Object.freeze({
            ...base, ...bindingOf(field, fields),
            get resultSchema() { return schema ??= base.resultSchema.check(Schema.makeFilter(check)) }
          })
        }
        if (!presence && sameProjection(base, field)) {
          return available[ast.tableName]?.mode === "optional" ? optionalColumn(base) : base
        }
      }
      scope ??= projectionScope(available, where)
      const nullability = scope.nullabilityOf(expression)
      const resultSchema = columnResultSchema(base, key, scope.facts, nullability)
      return Object.freeze({ ...base, ...bindingOf(field, fields), nullability, resultSchema })
    }
    return describe(expression, scope ??= projectionScope(available, where), bindingOf(field, fields))
  }))
}

// Derived sources and executors share these facts. Keep SQL and parameters local to each call.
export const planProjection = (plan: Query.Plan.Any, fields?: readonly FlattenedProjection[]): PlanProjection => {
  if (hasNoResult(plan)) return emptyProjection
  const cached = projections.get(plan)
  if (cached) return cached
  const operands = resultOperands(plan)
  const checks: Array<ReturnType<typeof singleLiteralCheck>> = []
  const columns = operands
    ? setColumns(plan, operands.map(projectionColumns))
    : describeColumns(plan, undefined, checks, fields)
  if (operands || columns.some(column => inherited.has(column))) compound.add(plan)
  const result = { columns, checks }
  projections.set(plan, result)
  return result
}

export const projectionColumns = (plan: Query.Plan.Any): readonly ProjectionColumn[] =>
  planProjection(plan).columns

type InputColumns = Readonly<Record<string, readonly ScopedColumn[]>>

// Keep the bound alias as well as the plan. Two aliases of the same set
// are independent when joined, and either one can be absent.
const inheritedSet = (
  plan: Query.Plan.Any, input?: InputColumns
): { readonly name: string; readonly plan: Query.Plan.Any } | undefined => {
  for (const column of projectionColumns(plan)) {
    const source = inherited.get(column)?.plan
    const { origin } = column
    if (source && origin.kind === "column" && !(input && Object.hasOwn(input, origin.tableName))) {
      return { name: origin.tableName, plan: source }
    }
  }
}

interface ApplicationProjection {
  readonly columns: readonly ScopedColumn[]
  readonly schema: Schema.Top
  readonly arms?: readonly ApplicationProjection[]
}

/** The decoded row schema is also available without compiling a driver decoder. */
export const resultSchema = <P extends Query.Plan.Any>(plan: P): Schema.Codec<Query.ResultRow<P>> =>
  applicationProjection(plan).schema as Schema.Codec<Query.ResultRow<P>>

export const applicationProjection = (plan: Query.Plan.Any | undefined): ApplicationProjection => {
  const projection = plan ? planProjection(plan) : emptyProjection
  return projection.application ??= plan
    ? buildApplicationProjection(plan)
    : { columns: emptyProjection.columns, schema: Schema.Struct({}) }
}

export const projectionKey = (column: Projection) => JSON.stringify(column.path)

const combineApplications = (
  columns: readonly ScopedColumn[], branches: readonly ApplicationProjection[]
): ApplicationProjection => ({
  columns,
  schema: unionSchema(branches.map(branch => branch.schema)),
  arms: branches.flatMap(branch => branch.arms ?? [branch])
})

/**
 * Traverse in the same order as flattenSelection. Ordinary leaves reuse their
 * compiled column. A presence check adds evidence only inside its own object,
 * so derived SQL columns and siblings retain their outer nullability.
 */
const buildApplicationProjection = (
  plan: Query.Plan.Any, targets?: ReadonlyMap<string, Expression.DbType.Any>, input?: InputColumns
): ApplicationProjection => {
  const operands = resultOperands(plan)
  if (operands) {
    // Keep whole-row constraints, replacing only codecs whose representation
    // has changed. Positions can differ even in the inner arms of nested sets.
    const output = targets ?? new Map(projectionColumns(plan).map(column => [projectionKey(column), column.dbType]))
    const branches = operands.map(operand => buildApplicationProjection(operand, output))
    return combineApplications(setColumns(plan, branches.map(branch => branch.columns)), branches)
  }
  // Walk in flattenSelection order. A presence check narrows only the
  // enclosing group, leaving derived SQL columns and siblings unchanged.
  const columns = projectionColumns(plan).slice()
  const source = hasSetColumns(plan) && inheritedSet(plan, input)
  if (source) {
    const arms = applicationProjection(source.plan).arms!.map(arm => {
      const byPath = new Map(arm.columns.map(column => [projectionKey(column), column]))
      const ordered = projectionColumns(source.plan).map(column => byPath.get(projectionKey(column))!)
      return buildApplicationProjection(plan, targets, { ...input, [source.name]: ordered })
    })
    return combineApplications(columns, arms)
  }
  const available = plan[RowSet.TypeId].available
  let index = 0
  const visit = (value: Query.SelectionShape, scope?: ProjectionScope, unreachable = false): Schema.Top => {
    if (Expression.TypeId in value) {
      if (scope) {
        const { path, alias } = columns[index]!
        columns[index] = describe(value, scope, { path, alias, unreachable })
      }
      let column = columns[index]!
      if (input && column.origin.kind === "column") {
        const name = column.origin.tableName
        const member = input[name]?.[inherited.get(column)?.index ?? -1]
        if (member && !member.unreachable) {
          const optional = available[name]?.mode === "optional"
          const schema = optional ? Schema.NullOr(member.resultSchema) : member.resultSchema
          column = {
            ...column, codec: member.codec, nullability: optional ? column.nullability : member.nullability,
            resultSchema: schema.check(Schema.makeFilter(Schema.is(column.resultSchema)))
          }
        }
      }
      columns[index] = targets ? promotedColumn(column, targets.get(projectionKey(column))) : column
      return columns[index++]!.resultSchema
    }
    const test = hasPresence(value) ? value.$present : undefined
    let mode: Expression.Nullability = "never"
    if (test) {
      scope ??= projectionScope(available, Query.getQueryState(plan).assumptions)
      mode = scope.nullabilityOf(test[ExpressionAst.TypeId].value)
      scope = projectionScope(available, assumeFormulaTrue(scope.assumptions, nullTestFormula("isNotNull", test[ExpressionAst.TypeId].value)), scope.window ?? scope)
    }
    const fields = Object.entries(value).flatMap(([key, child]) => {
      if (test && key === "$present") {
        index++
        return []
      }
      return [[key, visit(child, scope, unreachable || mode === "always")] as const]
    })
    const schema = Schema.Struct(Object.fromEntries(fields))
    return mode === "never" ? schema : mode === "maybe" ? Schema.NullOr(schema) : Schema.Null
  }
  return { columns, schema: visit(Query.getAst(plan).select) }
}
