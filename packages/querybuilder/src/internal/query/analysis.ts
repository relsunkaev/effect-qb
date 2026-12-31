import { isArray } from "../datatypes/guards.js"
import * as Casing from "../casing.js"
import { makeRequirements } from "./inspect-expression.js"
import type * as ExpressionAst from "../expression-ast.js"
import { projectionColumns, type ProjectionOrigin } from "../projection-model.js"
import * as Expression from "../scalar.js"
import * as RowSet from "../row-set.js"
import * as Table from "../table.js"
import * as Ast from "./ast.js"
import { incompleteInsert } from "./completeness.js"
import type { Plan } from "./plan.js"
import { statementCapability, supportedDialects, supportsFeature, type QueryCapability, type SqlFeature, type SupportedDialect } from "./requirements.js"
import { expressionNode, visitQuery, type QueryScope } from "./visitor.js"

/** A table reference, retaining aliases and schema identity across nested scopes. */
export interface TableAccess {
  readonly scope: number
  readonly schemaName: string
  readonly name: string
  readonly alias: string
  readonly physicalSchemaName: string
  readonly physicalName: string
  readonly access: "read" | "write" | "ddl"
}

export interface SourceDependency {
  readonly scope: number
  /** Scope introducing this name, or undefined for a still-unbound column. */
  readonly sourceScope: number | undefined
  readonly source: string
  readonly column: string
}

export interface UnboundedMutation {
  readonly statement: "update" | "delete" | "truncate"
  readonly tables: readonly string[]
  /** Present only when this statement explicitly opts in with Query.allowAllRows. */
  readonly allowAllRows?: true
}

export interface QueryAnalysis {
  readonly statement: Ast.QueryStatement
  readonly tables: readonly TableAccess[]
  readonly reads: readonly string[]
  readonly writes: readonly string[]
  readonly capabilities: readonly QueryCapability[]
  readonly requirements: readonly SqlFeature[]
  readonly dialects: readonly SupportedDialect[]
  readonly extensions: readonly string[]
  readonly dependencies: readonly SourceDependency[]
  readonly ctes: readonly string[]
  /** Logical input occurrences. Dialects can inline or expand them when binding SQL. */
  readonly parameters: number
  /** SQL fragments and routines without a read-only declaration may hide side effects. */
  readonly opaque: boolean
  /** True when a direct table scan orders by its full, immediate primary key. */
  readonly deterministicOrdering: boolean
  /** Mutations whose predicates can be true independently of the current row. */
  readonly unboundedMutations: readonly UnboundedMutation[]
  /** First INSERT missing required fields, including nested data-modifying statements. */
  readonly incompleteInsert?: { readonly scope: number; readonly table: string; readonly columns: readonly string[] }
}

/** Value-free events. Scope numbers identify statements within this traversal only. */
export interface QueryVisitor {
  readonly statement?: (event: { readonly scope: number, readonly statement: Ast.QueryStatement }) => void
  readonly subquery?: (event: { readonly scope: number, readonly statement: Ast.QueryStatement }) => void
  readonly mutation?: (event: { readonly scope: number, readonly statement: "insert" | "update" | "delete" | "merge" | "truncate" }) => void
  readonly table?: (event: TableAccess) => void
  readonly cte?: (event: { readonly scope: number, readonly name: string, readonly recursive: boolean }) => void
  readonly expression?: (event: { readonly scope: number, readonly kind: ExpressionAst.Any["kind"], readonly databaseType: string }) => void
  readonly parameter?: (event: { readonly scope: number, readonly name?: string }) => void
  readonly column?: (event: SourceDependency) => void
}

// Compare only stable leaves. Evaluating the same volatile function twice can give different results.
const sameOperand = (a: Expression.Any, b: Expression.Any): boolean => {
  const left = expressionNode(a)
  const right = expressionNode(b)
  if (left?.kind === "column" && right?.kind === "column") {
    return left.tableName === right.tableName && left.columnName === right.columnName
  }
  return (left?.kind === "literal" || left?.kind === "parameter") && left.kind === right?.kind &&
    left.value === right.value
}

const requiredOperand = (value: Expression.Any, ast: QueryScope["ast"]): boolean => {
  const node = expressionNode(value)
  if (node?.kind === "literal") return node.value !== null
  if (value[Expression.TypeId].nullability !== "never") return false
  return node?.kind === "parameter" || (node?.kind === "column" &&
    (node.tableName === ast.target?.tableName || !!ast.targets?.some((t) => t.tableName === node.tableName)) &&
    ast.joins.every(({ kind }) => kind !== "right" && kind !== "full"))
}

const opposite: Partial<Record<ExpressionAst.BinaryKind, ExpressionAst.BinaryKind>> = {
  eq: "neq", neq: "eq", gt: "lte", lt: "gte", lte: "gt", gte: "lt",
  isDistinctFrom: "isNotDistinctFrom", isNotDistinctFrom: "isDistinctFrom"
}

const isComparison = (node: ExpressionAst.Any): node is ExpressionAst.BinaryNode =>
  Object.hasOwn(opposite, node.kind)

const reverse: Partial<Record<ExpressionAst.BinaryKind, ExpressionAst.BinaryKind>> = {
  gt: "lt", lt: "gt", gte: "lte", lte: "gte"
}

// Index stable terms once per disjunction, including nested ORs and negated ANDs.
// Literal and bind identities stay local. No input value is serialized.
const complements = (ast: QueryScope["ast"]) => {
  const identities = new Map<unknown, number>()
  const seen = new Set<string>()
  const identity = (value: unknown) => {
    if (!identities.has(value)) identities.set(value, identities.size)
    return identities.get(value)
  }
  const key = (value: Expression.Any) => {
    const node = expressionNode(value)
    if (node.kind === "column") return JSON.stringify([node.tableName, node.columnName])
    if (node.kind === "parameter") return `p${identity(node.value)}`
    if (node.kind !== "literal") return
    // The same input can bind differently when aligned to different column codecs.
    const { dbType, driverValueMapping, runtimeSchema } = value[Expression.TypeId]
    return `l${identity(node.value)}:${identity(dbType)}:${identity(driverValueMapping)}:${identity(runtimeSchema)}`
  }
  const match = (test: string, inverse: string, negated: boolean) => {
    seen.add(negated ? inverse : test)
    return seen.has(negated ? test : inverse)
  }
  return (predicate: Expression.Any, negated: boolean) => {
    const node = expressionNode(predicate)
    if (node.kind === "column" && requiredOperand(predicate, ast)) {
      return match(`true:${key(predicate)}`, `false:${key(predicate)}`, negated)
    }
    if (node.kind === "isNull" || node.kind === "isNotNull") {
      const operand = key(node.value)
      return operand !== undefined && match(`null:${operand}`, `present:${operand}`, negated !== (node.kind === "isNotNull"))
    }
    // A comparison and its opposite both produce NULL for a missing operand.
    if (!isComparison(node) || (node.kind !== "isDistinctFrom" && node.kind !== "isNotDistinctFrom" &&
        (!requiredOperand(node.left, ast) || !requiredOperand(node.right, ast)))) return false
    const left = key(node.left)
    const right = key(node.right)
    if (left === undefined || right === undefined) return false
    // Reversing two columns can change which collation SQL uses.
    const swapped = expressionNode(node.left).kind !== "column" && expressionNode(node.right).kind === "column"
    const pair = swapped ? `${right}:${left}` : `${left}:${right}`
    const kind = swapped ? reverse[node.kind] ?? node.kind : node.kind
    return match(`${kind}:${pair}`, `${opposite[kind]}:${pair}`, negated)
  }
}

// Keep SQL NULL distinct from an unknown result. Neither NULL nor NOT NULL matches a row.
const constantPredicate = (predicate: Expression.Any, ast: QueryScope["ast"]): boolean | null | undefined => {
  const node = expressionNode(predicate)
  if (predicate[Expression.TypeId].nullability === "always") return null
  switch (node?.kind) {
    case "literal": return typeof node.value === "boolean" ? node.value : undefined
    // Untyped callers can pass no candidates. SQLite accepts this even for NULL.
    case "in":
    case "notIn": {
      const [value, ...candidates] = node.values
      if (!candidates.length) return node.kind === "notIn"
      if (value && requiredOperand(value, ast) && candidates.some(item => sameOperand(value, item))) {
        return node.kind === "in"
      }
      return undefined
    }
    case "between": {
      const [value, low, high] = node.values
      return value && low && high && requiredOperand(value, ast) && sameOperand(value, low) &&
        sameOperand(value, high) ? true : undefined
    }
    case "exists":
    case "inSubquery": {
      // A SELECT of the outer column without a source or filter always
      // produces one row. A correlated predicate can still eliminate it.
      const sub = node.plan[Ast.TypeId]
      if (sub.kind !== "select" || sub.from || sub.joins.length || sub.where.length || sub.having.length ||
          sub.limit || sub.offset || sub.groupBy.length || sub.fromSources?.length) return undefined
      if (node.kind === "exists") return true
      const [value] = Object.values(sub.select) as Expression.Any[]
      return value && requiredOperand(node.left, ast) && sameOperand(value, node.left) ? true : undefined
    }
    case "isNull":
    case "isNotNull": {
      if (node.value[Expression.TypeId].nullability === "always") return node.kind === "isNull"
      return requiredOperand(node.value, ast) ? node.kind === "isNotNull" : undefined
    }
    case "lt":
    case "lte":
    case "gt":
    case "gte":
    case "eq":
    case "neq":
    case "isDistinctFrom":
    case "isNotDistinctFrom": {
      const nullSafe = node.kind === "isDistinctFrom" || node.kind === "isNotDistinctFrom"
      const leftNull = node.left[Expression.TypeId].nullability === "always"
      const rightNull = node.right[Expression.TypeId].nullability === "always"
      if (leftNull || rightNull) {
        if (!nullSafe) return null
        if (leftNull && rightNull) return node.kind === "isNotDistinctFrom"
        return requiredOperand(leftNull ? node.right : node.left, ast) ? node.kind === "isDistinctFrom" : undefined
      }
      if (sameOperand(node.left, node.right) && (nullSafe || requiredOperand(node.left, ast))) {
        return node.kind === "eq" || node.kind === "isNotDistinctFrom" || node.kind === "lte" || node.kind === "gte"
      }
      const left = expressionNode(node.left)
      const right = expressionNode(node.right)
      if (left?.kind !== "literal" || right?.kind !== "literal") return undefined
      const a = left.value
      const b = right.value
      // Avoid assuming SQL collation or numeric coercion beyond exact integers.
      if (typeof a === "boolean" && typeof b === "boolean") {
        if (node.kind === "eq" || node.kind === "isNotDistinctFrom") return false
        return node.kind === "neq" || node.kind === "isDistinctFrom" ? true : undefined
      }
      if (typeof a !== "number" || typeof b !== "number" || !Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return undefined
      if (node.kind === "lt" || node.kind === "lte") return a < b
      if (node.kind === "gt" || node.kind === "gte") return a > b
      return node.kind === "neq" || node.kind === "isDistinctFrom"
    }
    default: return undefined
  }
}

type Filter =
  | boolean
  | { kind: "test"; predicate: Expression.Any; negated: boolean }
  | { kind: "and" | "or"; terms: Filter[] }

// Push NOT down before simplifying. At a WHERE leaf both NULL and NOT NULL
// exclude a row. Drop neutral terms before looking for complementary predicates,
// so nesting empty dynamic conditions cannot hide either half of an OR.
const simplifyFilter = (predicate: Expression.Any, ast: QueryScope["ast"], negated = false): Filter => {
  const node = expressionNode(predicate)
  if (node.kind === "not") return simplifyFilter(node.value, ast, !negated)
  if (node.kind === "and" || node.kind === "or") {
    const and = (node.kind === "and") !== negated
    const terms: Filter[] = []
    for (const value of node.values) {
      const term = simplifyFilter(value, ast, negated)
      if (term === !and) return term
      if (term !== and) terms.push(term)
    }
    if (!terms.length) return and
    if (terms.length === 1) return terms[0]!
    return { kind: and ? "and" : "or", terms }
  }
  const value = constantPredicate(predicate, ast)
  if (value === null) return false
  if (value !== undefined) return value !== negated
  return { kind: "test", predicate, negated }
}

// A bind-only or source-only condition can match every row of a mutation target.
const mayMatchEveryRow = (
  filter: Filter, ast: QueryScope["ast"], target: string, matches?: ReturnType<typeof complements>
): boolean => {
  if (typeof filter === "boolean") return filter
  if (filter.kind === "test") {
    return !Object.hasOwn(filter.predicate[Expression.TypeId].dependencies, target) ||
      !!matches?.(filter.predicate, filter.negated)
  }
  if (filter.kind === "and") return filter.terms.every(term => mayMatchEveryRow(term, ast, target))
  const disjunction = matches ?? complements(ast)
  return filter.terms.some(term => mayMatchEveryRow(term, ast, target, disjunction))
}

export const tableName = (name: string, schemaName = "public") =>
  schemaName === "public" ? name : `${schemaName}.${name}`

const declaringScope = (scope: QueryScope, name: string): number | undefined => {
  for (let current: QueryScope | undefined = scope; current; current = current.parent) {
    if (current.aliases.has(name)) return current.id
  }
  return undefined
}

export const collectUnboundedMutations = (ast: QueryScope["ast"], mutations: UnboundedMutation[]) => {
  if (ast.kind !== "truncate" && ast.kind !== "update" && ast.kind !== "delete") return
  const targets = ast.targets ?? (ast.target ? [ast.target] : [])
  const filters = ast.where.map(({ predicate }) => simplifyFilter(predicate, ast))
  const tables: string[] = []
  for (const target of targets) {
    if (ast.kind === "truncate" || filters.every(filter => mayMatchEveryRow(filter, ast, target.tableName))) {
      tables.push(tableName(target.baseTableName, (target.source as Table.AnyTable)[Table.TypeId]?.schemaName))
    }
  }
  if (tables.length) mutations.push(Object.freeze({
    statement: ast.kind,
    ...(ast.allowAllRows === true && { allowAllRows: true as const }),
    tables: Object.freeze(tables)
  }))
}

// Conservative by design. Joins and derived sources can repeat even a complete key.
export const deterministicOrdering = (ast: QueryScope["ast"]): boolean => {
  if (ast.kind !== "select" || !ast.from || !ast.orderBy.length || ast.joins.length ||
    ast.groupBy.length || ast.setOperations?.length || ast.fromSources?.length) return false
  const source = ast.from.source as Table.AnyTable
  const key = source[Table.TypeId]?.primaryKey
  if (!key?.length || source[Table.OptionsSymbol].some((option) =>
    option.kind === "primaryKey" && (option.deferrable || option.initiallyDeferred))) return false
  const ordered = new Set<string>()
  for (const term of ast.orderBy) {
    const node = expressionNode(term.value)
    if (node?.kind !== "column" || node.tableName !== ast.from.tableName) return false
    ordered.add(node.columnName)
  }
  return key.every((column) => ordered.has(column))
}

// These statements cannot occur in a projected expression or a subquery.
const standaloneRequirements = (ast: QueryScope["ast"], features: Set<SqlFeature>) => {
  if (ast.kind === "truncate") {
    features.add("truncate")
    if (ast.truncate?.cascade || ast.truncate?.restartIdentity) features.add("truncateOptions")
  }
  if (ast.transaction?.kind === "transaction") {
    if (ast.transaction.readOnly !== undefined || ast.transaction.isolationLevel !== undefined) features.add("transactionOptions")
    if (ast.transaction.isolationLevel !== undefined) features.add("transactionIsolation")
  }
  if (ast.ddl?.kind === "createIndex" && ast.ddl.ifNotExists) features.add("createIndexIfNotExists")
  if (ast.ddl?.kind === "dropIndex" && ast.ddl.ifExists) features.add("dropIndexIfExists")
  if (ast.ddl?.kind === "createTable" && ast.ddl.ifNotExists) features.add("createTableIfNotExists")
  if (ast.ddl?.kind === "dropTable" && ast.ddl.ifExists) features.add("dropTableIfExists")
}

type Validation = Pick<QueryAnalysis, "statement" | "requirements" | "dialects" | "dependencies" | "incompleteInsert"> & {
  readonly reusable: boolean
}
interface RenderChecks {
  readonly stable?: (value: Expression.Any, node: ExpressionAst.Any) => boolean
}

const empty = /*#__PURE__*/ Object.freeze([] as const)
export const allDialects = /*#__PURE__*/ Object.freeze([...supportedDialects])
const list = <T>(items: Set<T>): readonly T[] => items.size ? Object.freeze([...items]) : empty

// Renderers need scope and capability checks, but no policy or inspection report.
export function inspect(plan: Plan.Any, visitor: undefined, mode: RenderChecks): Validation
export function inspect(plan: Plan.Any, visitor?: QueryVisitor, mode?: "cache"): QueryAnalysis
export function inspect(plan: Plan.Any, visitor?: QueryVisitor, mode?: "cache" | RenderChecks): Validation | QueryAnalysis {
  const render = typeof mode === "object"
  const stable = render ? mode.stable : undefined
  let reusable = stable !== undefined
  let cache = mode === "cache"
  const tables: TableAccess[] = []
  const reads = new Set<string>()
  const writes = new Set<string>()
  const { visitor: features, requirements, extensions, typeExtensions } = makeRequirements(render)
  const capabilities = new Set<QueryCapability>()
  const concrete = new Set<string>()
  const dependencies: SourceDependency[] = []
  const ctes: string[] = []
  const unboundedMutations: UnboundedMutation[] = []
  let missingInsert: QueryAnalysis["incompleteInsert"]
  let parameters = 0
  let opaque = false

  const dialect = (name: string | undefined) => {
    if (name && name !== "standard") concrete.add(name)
  }
  visitQuery(plan, {
    requirements,
    statement(scope, current) {
      const { id, ast } = scope
      if (ast.kind !== "select") cache = reusable = false
      visitor?.statement?.({ scope: id, statement: ast.kind })
      if (id !== 0) visitor?.subquery?.({ scope: id, statement: ast.kind })
      if (ast.kind === "insert" || ast.kind === "update" || ast.kind === "delete" || ast.kind === "merge" || ast.kind === "truncate") {
        visitor?.mutation?.({ scope: id, statement: ast.kind })
      }
      dialect(current[RowSet.TypeId]?.dialect)
      standaloneRequirements(ast, requirements)
      missingInsert ??= incompleteInsert(scope)
      if (render) return
      capabilities.add(statementCapability[ast.kind])
      if (ast.kind === "select" && ast.lock) capabilities.add("locking")
      collectUnboundedMutations(ast, unboundedMutations)
    },
    cte(scope, source) {
      visitor?.cte?.({ scope: scope.id, name: source.name, recursive: source.recursive ?? false })
      ctes.push(source.name)
      features.cte(scope, source)
    },
    columnDefinition({ metadata }) {
      if (!render) typeExtensions(metadata.dbType)
      if (isArray(metadata.dbType)) requirements.add("arrayColumn")
      if (metadata.identity) requirements.add("identityColumn")
    },
    tableOption(option) {
      if (option?.kind === "unique" && option.nullsNotDistinct) requirements.add("uniqueNullsNotDistinct")
      if (option?.kind !== "unique" && option?.kind !== "primaryKey" && option?.kind !== "foreignKey") return
      if (!option.deferrable && !option.initiallyDeferred) return
      requirements.add(option.kind === "unique" ? "deferrableUnique" :
        option.kind === "primaryKey" ? "deferrablePrimaryKey" : "deferrableForeignKey")
    },
    source(scope, clause, role, structured) {
      features.source(scope, clause, role, structured)
      const { id, ast } = scope
      if (structured) {
        reusable = false
        dialect(structured.dialect)
        return
      }
      const source = clause.source as Table.AnyTable
      const metadata = source[Table.TypeId]
      if (!metadata) {
        reusable = false
        return
      }
      // A user-supplied naming function may return a different name on each call.
      if (metadata.casing) cache = reusable = false
      dialect(source[RowSet.TypeId]?.dialect)
      if (render && !metadata.casing) return
      const schemaName = metadata.schemaName ?? "public"
      const access = role === "source" ? "read" : statementCapability[ast.kind] === "ddl" ? "ddl" : "write"
      const table: TableAccess = {
        scope: id, name: metadata.baseName, schemaName, alias: clause.tableName, access,
        physicalSchemaName: Casing.applyCategory(metadata.casing, "schemas", schemaName),
        physicalName: Casing.applyCategory(metadata.casing, "tables", metadata.baseName)
      }
      visitor?.table?.(table)
      tables.push(table)
      if (access === "read") reads.add(tableName(table.name, schemaName))
      else writes.add(tableName(table.name, schemaName))
    },
    expression(scope, value, node) {
      const metadata = value[Expression.TypeId]
      visitor?.expression?.({ scope: scope.id, kind: node.kind, databaseType: metadata.dbType.kind })
      dialect(metadata.dialect)
      if (reusable && stable) reusable = stable(value, node)
      features.expression(scope, value, node)
      switch (node.kind) {
        case "column":
        case "excluded": {
          let source = node.kind === "excluded" ? "excluded" : node.tableName
          if (source === "" && scope.ast.kind === "createTable") source = scope.ast.target?.tableName ?? source
          const sourceScope = node.kind === "excluded" ? scope.id : declaringScope(scope, source)
          if (render && sourceScope !== undefined) break
          const dependency = { scope: scope.id, sourceScope, source, column: node.columnName }
          visitor?.column?.(dependency)
          dependencies.push(dependency)
          break
        }
        case "function":
          if (node.readOnly === false) opaque = true
          if (node.name === "nextval" && metadata.dialect === "postgres" && !scope.ast.ddl) capabilities.add("write")
          break
        case "customSql":
          if (node.readOnly !== true) opaque = true
          dialect(node.dialect)
      }
    },
    opaque() {
      opaque = true
    },
    parameter(scope, name) {
      visitor?.parameter?.({ scope: scope.id, ...(name === undefined ? {} : { name }) })
      parameters++
    }
  })
  if (opaque && !plan[Ast.TypeId].ddl) capabilities.add("opaque")
  const required = list(requirements)
  const dialects = !concrete.size && !required.length ? allDialects : supportedDialects.filter((engine) =>
    (concrete.size === 0 || (concrete.size === 1 && concrete.has(engine))) &&
    required.every((feature) => supportsFeature(engine, feature, required)))
  if (render) return {
    statement: plan[Ast.TypeId].kind, requirements: required, dialects, dependencies, reusable,
    ...(missingInsert && { incompleteInsert: missingInsert })
  }
  tables.forEach(Object.freeze)
  dependencies.forEach(Object.freeze)
  const report = Object.freeze({
    statement: plan[Ast.TypeId].kind, deterministicOrdering: deterministicOrdering(plan[Ast.TypeId]),
    tables: Object.freeze(tables), reads: list(reads), writes: list(writes),
    requirements: required, dialects: Object.freeze(dialects),
    capabilities: list(capabilities), extensions: list(extensions),
    dependencies: Object.freeze(dependencies), ctes: Object.freeze(ctes), parameters, opaque,
    unboundedMutations: Object.freeze(unboundedMutations),
    ...(missingInsert && { incompleteInsert: missingInsert })
  })
  if (cache) analyses.set(plan, report)
  return report
}

// Share immutable public inspection reports. Execution and rendering inspect
// their input directly and own the cache for that operation.
const analyses = /*#__PURE__*/ new WeakMap<Plan.Any, QueryAnalysis>()

/** Inspect the logical query without compiling SQL, invoking codecs or exposing bind values. */
export const analyze = (plan: Plan.Any): QueryAnalysis =>
  analyses.get(plan) ?? inspect(plan, undefined, "cache")

export const visit = (plan: Plan.Any, visitor: QueryVisitor): void => {
  inspect(plan, visitor)
}

export const tables = (plan: Plan.Any) => analyze(plan).tables
export const capabilities = (plan: Plan.Any) => analyze(plan).capabilities
export const requirements = (plan: Plan.Any) => analyze(plan).requirements
export const dialects = (plan: Plan.Any) => analyze(plan).dialects
export const dependencies = (plan: Plan.Any) => analyze(plan).dependencies
export const parameters = (plan: Plan.Any) => analyze(plan).parameters

/** Result shape without retaining expressions, values or codecs in tooling output. */
export interface Projection {
  readonly alias: string
  readonly path: readonly string[]
  readonly databaseType: string
  readonly nullability: Expression.Nullability
  readonly origin: ProjectionOrigin
}

export const projections = (plan: Plan.Any): readonly Projection[] =>
  projectionColumns(plan).map(({ alias, path, dbType, nullability, origin }) =>
    ({ alias, path: [...path], databaseType: dbType.kind, nullability, origin: { ...origin } }))

/** Reuse an existing inspection when checking stream or explain eligibility. */
export const hasWriteCapability = (input: Plan.Any | QueryAnalysis): boolean => {
  const report = Ast.TypeId in input ? analyze(input) : input
  return report.capabilities.some((capability) => capability === "write" || capability === "ddl" || capability === "transaction")
}
