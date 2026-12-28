import * as Casing from "../casing.js"
import type * as ExpressionAst from "../expression-ast.js"
import { projectionColumns, type ProjectionOrigin } from "../projection-model.js"
import * as Expression from "../scalar.js"
import * as RowSet from "../row-set.js"
import * as Table from "../table.js"
import * as Ast from "./ast.js"
import type { Plan } from "./plan.js"
import { supportedDialects, supportsFeature, type QueryCapability, type SqlFeature, type SupportedDialect } from "./requirements.js"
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
  /** Mutations whose predicates can be true independently of the current row. */
  readonly unboundedMutations: readonly UnboundedMutation[]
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

const statementCapability = {
  select: "read", set: "read",
  insert: "write", update: "write", delete: "write", merge: "write", truncate: "write",
  createTable: "ddl", createIndex: "ddl", dropTable: "ddl", dropIndex: "ddl", alterTable: "ddl",
  transaction: "transaction", commit: "transaction", rollback: "transaction", savepoint: "transaction",
  rollbackTo: "transaction", releaseSavepoint: "transaction"
} as const satisfies Record<Ast.QueryStatement, QueryCapability>

const collectRequirements = (ast: QueryScope["ast"], features: Set<SqlFeature>): void => {
  if (ast.distinctOn?.length) features.add("distinctOn")
  if (ast.lock) features.add(ast.kind === "select" ? "rowLocking" : "mysqlMutationModifier")
  if (ast.joins.some((join) => join.kind === "full")) features.add("fullJoin")
  if (ast.joins.some((join) => join.kind === "right")) features.add("rightJoin")
  for (const operation of ast.setOperations ?? []) {
    if (operation.kind !== "union") features.add(operation.all ? "setAll" : "setIntersection")
  }
  if (ast.kind === "merge") features.add("merge")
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
  if (ast.conflict) {
    features.add("insertConflict")
    if (ast.conflict.target?.kind === "constraint") features.add("conflictConstraint")
    if (ast.conflict.where || (ast.conflict.target?.kind === "columns" && ast.conflict.target.where)) features.add("conflictWhere")
  }
  if (ast.kind === "update" || ast.kind === "delete") {
    if (ast.limit) features.add("mysqlMutationLimit")
    if (ast.orderBy.length) features.add("mysqlMutationOrder")
    if (ast.targets && ast.targets.length > 1) features.add(ast.kind === "update" ? "multiUpdate" : "multiDelete")
    if (ast.joins.length || ast.fromSources?.length) features.add(ast.kind === "update" ? "joinedUpdate" : "joinedDelete")
  }
  if (statementCapability[ast.kind] === "write" && Object.keys(ast.select).length) features.add("returning")
}

// Keep SQL NULL distinct from an unknown result. Neither NULL nor NOT NULL matches a row.
const constantPredicate = (predicate: Expression.Any, ast: QueryScope["ast"]): boolean | null | undefined => {
  const node = expressionNode(predicate)
  if (predicate[Expression.TypeId].nullability === "always") return null
  const requiredTargetColumn = (value: Expression.Any) => {
    const column = expressionNode(value)
    return column?.kind === "column" &&
      (column.tableName === ast.target?.tableName || ast.targets?.some((t) => t.tableName === column.tableName)) &&
      value[Expression.TypeId].nullability === "never" &&
      ast.joins.every(({ kind }) => kind !== "right" && kind !== "full")
  }
  switch (node?.kind) {
    case "literal": return typeof node.value === "boolean" ? node.value : undefined
    case "isNull":
    case "isNotNull": {
      const operand = expressionNode(node.value)
      if (node.value[Expression.TypeId].nullability === "always") return node.kind === "isNull"
      if (operand?.kind === "literal") return (operand.value === null) === (node.kind === "isNull")
      if (requiredTargetColumn(node.value) || (operand?.kind === "parameter" && node.value[Expression.TypeId].nullability === "never")) {
        return node.kind === "isNotNull"
      }
      return undefined
    }
    case "lt":
    case "lte":
    case "gt":
    case "gte": {
      if (node.left[Expression.TypeId].nullability === "always" || node.right[Expression.TypeId].nullability === "always") return null
      const left = expressionNode(node.left)
      const right = expressionNode(node.right)
      if (left?.kind !== "literal" || right?.kind !== "literal" ||
        typeof left.value !== "number" || typeof right.value !== "number" ||
        !Number.isSafeInteger(left.value) || !Number.isSafeInteger(right.value)) return undefined
      if (node.kind === "lt") return left.value < right.value
      if (node.kind === "lte") return left.value <= right.value
      if (node.kind === "gt") return left.value > right.value
      return left.value >= right.value
    }
    case "eq":
    case "neq":
    case "isDistinctFrom":
    case "isNotDistinctFrom": {
      const left = expressionNode(node.left)
      const right = expressionNode(node.right)
      const nullSafe = node.kind === "isDistinctFrom" || node.kind === "isNotDistinctFrom"
      const positive = node.kind === "eq" || node.kind === "isNotDistinctFrom"
      const leftNull = node.left[Expression.TypeId].nullability === "always"
      const rightNull = node.right[Expression.TypeId].nullability === "always"
      if (!nullSafe && (leftNull || rightNull)) return null
      if (leftNull && rightNull) return positive
      if (left?.kind === "parameter" && right?.kind === "parameter" && left.value === right.value) return positive
      if (left?.kind === "literal" && right?.kind === "literal") {
        if (left.value === right.value && (nullSafe || left.value !== null)) return positive
        if ((typeof left.value === "boolean" && typeof right.value === "boolean") ||
          (Number.isSafeInteger(left.value) && Number.isSafeInteger(right.value))) return !positive
      }
      if ((nullSafe || requiredTargetColumn(node.left)) && left?.kind === "column" && right?.kind === "column" &&
        left.tableName === right.tableName && left.columnName === right.columnName) return positive
      return undefined
    }
    default: return undefined
  }
}

// A bind-only or source-only condition can match every row of a mutation target.
// Push negation through AND / OR so an independent disjunct cannot bypass a row filter.
const mayMatchEveryRow = (predicate: Expression.Any, ast: QueryScope["ast"], target: string, negated = false): boolean => {
  const node = expressionNode(predicate)
  if (node?.kind === "not") return mayMatchEveryRow(node.value, ast, target, !negated)
  if (node?.kind === "and" || node?.kind === "or") {
    const check = (value: Expression.Any) => mayMatchEveryRow(value, ast, target, negated)
    return (node.kind === "and") !== negated ? node.values.every(check) : node.values.some(check)
  }
  const value = constantPredicate(predicate, ast)
  if (value === null) return false
  if (value !== undefined) return value !== negated
  return !Object.hasOwn(predicate[Expression.TypeId].dependencies, target)
}

const tableName = (name: string, schemaName = "public") =>
  schemaName === "public" ? name : `${schemaName}.${name}`

const declaringScope = (scope: QueryScope, name: string): number | undefined => {
  for (let current: QueryScope | undefined = scope; current; current = current.parent) {
    if (current.aliases.has(name)) return current.id
  }
  return undefined
}

const inspect = (plan: Plan.Any, visitor?: QueryVisitor): QueryAnalysis => {
  const tables: TableAccess[] = []
  const reads = new Set<string>()
  const writes = new Set<string>()
  const requirements = new Set<SqlFeature>()
  const capabilities = new Set<QueryCapability>()
  const concrete = new Set<string>()
  const extensions = new Set<string>()
  const dependencies: SourceDependency[] = []
  const ctes: string[] = []
  const unboundedMutations: UnboundedMutation[] = []
  let parameters = 0
  let opaque = false

  const dialect = (name: string | undefined) => {
    if (name && name !== "standard") concrete.add(name)
  }
  const extension = (metadata: unknown) => {
    if (typeof metadata === "object" && metadata !== null && "extension" in metadata && typeof metadata.extension === "string") {
      extensions.add(metadata.extension)
    }
  }
  visitQuery(plan, {
    statement({ id, ast }, current) {
      visitor?.statement?.({ scope: id, statement: ast.kind })
      if (id !== 0) visitor?.subquery?.({ scope: id, statement: ast.kind })
      if (ast.kind === "insert" || ast.kind === "update" || ast.kind === "delete" || ast.kind === "merge" || ast.kind === "truncate") {
        visitor?.mutation?.({ scope: id, statement: ast.kind })
      }
      dialect(current[RowSet.TypeId]?.dialect)
      capabilities.add(statementCapability[ast.kind])
      if (ast.kind === "select" && ast.lock) capabilities.add("locking")
      collectRequirements(ast, requirements)
      if (ast.kind === "truncate" || ast.kind === "update" || ast.kind === "delete") {
        const targets = ast.targets ?? (ast.target ? [ast.target] : [])
        const unfiltered = targets.filter((target) => ast.kind === "truncate" ||
          ast.where.every(({ predicate }) => mayMatchEveryRow(predicate, ast, target.tableName)))
        if (unfiltered.length) unboundedMutations.push({
          statement: ast.kind,
          tables: unfiltered.map(({ baseTableName, source }) => tableName(baseTableName, (source as Table.AnyTable)[Table.TypeId]?.schemaName))
        })
      }
    },
    cte(scope, source) {
      visitor?.cte?.({ scope: scope.id, name: source.name, recursive: source.recursive ?? false })
      ctes.push(source.name)
      if (statementCapability[source.plan[Ast.TypeId].kind as Ast.QueryStatement] === "write") requirements.add("modifyingCte")
    },
    source({ id, ast }, clause, role, structured) {
      if (structured) {
        dialect(structured.dialect)
        if (structured.kind === "lateral") requirements.add("lateral")
        if (structured.kind === "tableFunction" && structured.functionName === "generate_series") requirements.add("generateSeries")
        return
      }
      const source = clause.source as Table.AnyTable
      const metadata = source[Table.TypeId]
      if (!metadata) return
      dialect(source[RowSet.TypeId]?.dialect)
      if (ast.kind === "createTable" && metadata.kind === "schema") {
        for (const field of Object.values(metadata.fields)) extension(field.metadata.dbType)
      }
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
      extension(metadata.dbType)
      switch (node.kind) {
        case "column":
        case "excluded": {
          let source = node.kind === "excluded" ? "excluded" : node.tableName
          if (source === "" && scope.ast.kind === "createTable") source = scope.ast.target?.tableName ?? source
          const dependency = {
            scope: scope.id, sourceScope: node.kind === "excluded" ? scope.id : declaringScope(scope, source),
            source, column: node.columnName
          }
          visitor?.column?.(dependency)
          dependencies.push(dependency)
          break
        }
        case "regexMatch":
        case "regexIMatch":
        case "regexNotMatch":
        case "regexNotIMatch":
          requirements.add("regex")
          break
        case "comparisonAny":
        case "comparisonAll":
          requirements.add("quantifiedComparison")
          break
        case "function":
          if (node.readOnly === false) opaque = true
          if (node.name === "uuid_generate_v4" && metadata.dialect === "postgres") extensions.add("uuid-ossp")
          if (node.name === "nextval" && metadata.dialect === "postgres" && !scope.ast.ddl) capabilities.add("write")
          break
        case "cast":
          extension(node.target)
          break
        case "customSql":
          if (node.readOnly !== true) opaque = true
          extension(node)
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
  const dialects = supportedDialects.filter((engine) =>
    (concrete.size === 0 || (concrete.size === 1 && concrete.has(engine))) &&
    [...requirements].every((feature) => supportsFeature(engine, feature)))
  return {
    statement: plan[Ast.TypeId].kind, tables, reads: [...reads], writes: [...writes],
    requirements: [...requirements], dialects, capabilities: [...capabilities], extensions: [...extensions],
    dependencies, ctes, parameters, opaque, unboundedMutations
  }
}

/** Inspect the logical query without compiling SQL, invoking codecs or exposing bind values. */
export const analyze = (plan: Plan.Any): QueryAnalysis => inspect(plan)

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
