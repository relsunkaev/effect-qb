import * as Casing from "../casing.js"
import { makeRequirements, statementCapability } from "./inspect-expression.js"
import type * as ExpressionAst from "../expression-ast.js"
import { projectionColumns, type ProjectionOrigin } from "../projection-model.js"
import * as Expression from "../scalar.js"
import * as RowSet from "../row-set.js"
import * as Table from "../table.js"
import * as Ast from "./ast.js"
import { orderedTable } from "./order-proof.js"
import type { CapabilitiesOfPlan, Plan, RequirementsOf, StatementOfPlan } from "./plan.js"
import type { Dialects, Extensions, ReadTables, WrittenTables } from "./inspection-types.js"
import { supportedDialects, supportsFeature, type QueryCapability, type SqlFeature, type SupportedDialect } from "./requirements.js"
import { visitQuery, type QueryScope } from "./visitor.js"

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

// Keep dynamic plans and the bare QueryAnalysis annotation broad. The
// traversal owns ordering, counts, scope IDs and occurrences.
export type QueryAnalysis<P extends Plan.Any = Plan.Any> =
  Ast.QueryStatement extends StatementOfPlan<P> ? Report : Report<
    StatementOfPlan<P>, ReadTables<P>, WrittenTables<P>, CapabilitiesOfPlan<P>,
    RequirementsOf<P>, Extract<SupportedDialect, Dialects<P>>, Extensions<P>
  >

// Checking whether a feature is present is useful even when the compiler
// knows it cannot occur. Keep the lookup methods as broad as the original API.
export interface Names<Value extends All, All> extends ReadonlyArray<Value> {
  includes(value: All, fromIndex?: number): boolean
  indexOf(value: All, fromIndex?: number): number
  lastIndexOf(value: All, fromIndex?: number): number
}

/** Value-free inspection data. Use QueryAnalysis<P> to infer these facts from a plan. */
export interface Report<
  Statement extends Ast.QueryStatement = Ast.QueryStatement,
  Read extends string = string, Written extends string = string,
  Capability extends QueryCapability = QueryCapability, Feature extends SqlFeature = SqlFeature,
  Dialect extends SupportedDialect = SupportedDialect, Extension extends string = string
> {
  readonly statement: Statement
  readonly tables: readonly TableAccess[]
  readonly reads: Names<Read, string>
  readonly writes: Names<Written, string>
  readonly capabilities: Names<Capability, QueryCapability>
  readonly requirements: Names<Feature, SqlFeature>
  readonly dialects: Names<Dialect, SupportedDialect>
  readonly extensions: Names<Extension, string>
  readonly dependencies: readonly SourceDependency[]
  readonly ctes: readonly string[]
  /** Logical input occurrences. Dialects can inline or expand them when binding SQL. */
  readonly parameters: number
  /** SQL fragments and routines without a read-only declaration may hide side effects. */
  readonly opaque: boolean
  /** True when a direct table scan orders by a full immediate key that cannot tie. */
  readonly deterministicOrdering: boolean
  /** Mutations whose predicates can be true independently of the current row. */
  readonly unboundedMutations: readonly UnboundedMutation[]
  /** First PostgreSQL object aggregate whose key can be NULL after joining. */
  readonly nullableObjectKey?: "json_object_agg" | "jsonb_object_agg"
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

export const tableName = (name: string, schemaName = "public") =>
  schemaName === "public" ? name : `${schemaName}.${name}`

const declaringScope = (scope: QueryScope, name: string): number | undefined => {
  for (let current: QueryScope | undefined = scope; current; current = current.parent) {
    if (current.aliases.has(name)) return current.id
  }
  return undefined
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

export const collectUnboundedMutations = (ast: QueryScope["ast"], mutations: UnboundedMutation[]) => {
  if (ast.kind !== "truncate" && ast.kind !== "update" && ast.kind !== "delete") return
  const targets = Table.writableChecks(ast.target!.source as Table.AnyTable).unboundedTargets(ast)
  if (targets.length) mutations.push(Object.freeze({
    statement: ast.kind,
    ...(ast.allowAllRows === true && { allowAllRows: true }),
    tables: Object.freeze(targets.map(({ baseTableName, source }) =>
      tableName(baseTableName, (source as Table.AnyTable)[Table.TypeId]?.schemaName)))
  }))
}

type Validation = Pick<QueryAnalysis, "statement" | "requirements" | "dialects" | "dependencies" | "incompleteInsert" | "nullableObjectKey"> & {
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
  let nullableObjectKey: QueryAnalysis["nullableObjectKey"]
  let parameters = 0
  let opaque = false

  const dialect = (name: string | undefined) => {
    if (name && name !== "standard") concrete.add(name)
  }
  visitQuery(plan, {
    statement(scope, current) {
      const { id, ast } = scope
      if (ast.kind !== "select") cache = reusable = false
      visitor?.statement?.({ scope: id, statement: ast.kind })
      if (id !== 0) visitor?.subquery?.({ scope: id, statement: ast.kind })
      if (ast.kind === "insert" || ast.kind === "update" || ast.kind === "delete" || ast.kind === "merge" || ast.kind === "truncate") {
        visitor?.mutation?.({ scope: id, statement: ast.kind })
      }
      dialect(current[RowSet.TypeId]?.dialect)
      features.statement(scope)
      standaloneRequirements(ast, requirements)
      if (ast.kind === "createTable" && ast.target) {
        const source = ast.target.source as Table.AnyTable
        const table = source[Table.TypeId]
        Table.writableChecks(source).validateDdlFields(table.baseName, table.fields, requirements)
      }
      if (!missingInsert && (ast.kind === "insert" || ast.merge?.whenNotMatched)) {
        const target = ast.into ?? ast.target
        if (target) missingInsert = Table.writableChecks(target.source as Table.AnyTable).incompleteInsert(scope)
      }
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
    ddl: { requirements, typeExtensions: render ? undefined : typeExtensions },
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
    expression(scope, value, node, windowCall) {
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
          if (node.aggregateCall) nullableObjectKey ??= node.checkObjectKey?.(scope, value, node, windowCall)
          if (node.readOnly === false) opaque = true
          if ((node.name === "nextval" || node.name === "pg_catalog.nextval") && metadata.dialect === "postgres" && !scope.ast.ddl) capabilities.add("write")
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
    ...(nullableObjectKey && { nullableObjectKey }),
    ...(missingInsert && { incompleteInsert: missingInsert })
  }
  tables.forEach(Object.freeze)
  dependencies.forEach(Object.freeze)
  const report = Object.freeze({
    statement: plan[Ast.TypeId].kind, deterministicOrdering: orderedTable(plan[Ast.TypeId]) !== undefined,
    tables: Object.freeze(tables), reads: list(reads), writes: list(writes),
    requirements: required, dialects: Object.freeze(dialects),
    capabilities: list(capabilities), extensions: list(extensions),
    dependencies: Object.freeze(dependencies), ctes: Object.freeze(ctes), parameters, opaque,
    unboundedMutations: Object.freeze(unboundedMutations),
    ...(nullableObjectKey && { nullableObjectKey }),
    ...(missingInsert && { incompleteInsert: missingInsert })
  })
  if (cache) analyses.set(plan, report)
  return report
}

// Share immutable public inspection reports. Execution and rendering inspect
// their input directly and own the cache for that operation.
const analyses = /*#__PURE__*/ new WeakMap<Plan.Any, QueryAnalysis>()

/** Inspect the logical query without compiling SQL, invoking codecs or exposing bind values. */
export const analyze = <P extends Plan.Any>(plan: P): QueryAnalysis<P> =>
  (analyses.get(plan) ?? inspect(plan, undefined, "cache")) as QueryAnalysis<P>

export const visit = (plan: Plan.Any, visitor: QueryVisitor): void => {
  inspect(plan, visitor)
}

export const tables = (plan: Plan.Any) => analyze(plan).tables
export const capabilities = <P extends Plan.Any>(plan: P): QueryAnalysis<P>["capabilities"] => analyze(plan).capabilities
export const requirements = <P extends Plan.Any>(plan: P): QueryAnalysis<P>["requirements"] => analyze(plan).requirements
export const dialects = <P extends Plan.Any>(plan: P): QueryAnalysis<P>["dialects"] => analyze(plan).dialects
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
