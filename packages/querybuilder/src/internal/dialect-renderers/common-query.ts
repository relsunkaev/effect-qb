import * as Schema from "effect/Schema"
import * as Expression from "../scalar.js"
import * as Table from "../table.js"
import * as Query from "../query/plan.js"
import { isAggregateCall, type Any as ExpressionNode, type Subquery } from "../expression-ast.js"
import { groupingKeyOfExpression } from "../grouping-key.js"
import { expressionChildren, expressionNode, expressionWalker, structuredSource, visitQuery, type QueryScope } from "../query/visitor.js"
import type * as QueryAst from "../query/ast.js"
import type { RenderState, SqlDialect, RenderedAst } from "../dialect.js"
import { flattenSelection, type FlattenedProjection, type Projection } from "../projections.js"
import { compileDriverEncoder, renderSelectSql } from "../runtime/driver-value-mapping.js"
import { resultTypes } from "../runtime/branch-type.js"
import { normalizeDbValue } from "../runtime/normalize.js"
import { expressionDriverContext, renderCommonExpression } from "./common-expression.js"
import { renderNestedQuery, renderSqliteOperand } from "./query-scope.js"
import { simpleFields } from "../query/simple-plan.js"
import { quoteColumn, registerQuerySources, renderPhysicalTable } from "./source-context.js"
import { postgresParameterType } from "../datatypes/postgres-type.js"

const projectionOf = ({ path, alias, presence }: FlattenedProjection): Projection =>
  presence ? { path, alias, presence } : { path, alias }

export const renderSetQuery: SqlDialect["renderQueryAst"] = (ast, state, dialect) => {
  // Set comparison and deduplication must see database-native values. An
  // operand-specific encoding would also be impossible to undo on a mixed row.
  const operand = (plan: Query.Plan.Any) => dialect.name === "sqlite"
    ? renderSqliteOperand(plan, { ...state, projection: "server" }, dialect).sql
    : `(${renderNestedQuery(plan, state, dialect).sql})`
  const parts = [operand(ast.setBase as Query.Plan.Any)]
  for (const entry of ast.setOperations ?? []) {
    if ((dialect.name === "standard" || dialect.name === "sqlite") && entry.all && entry.kind !== "union") {
      throw new Error(`Unsupported ${dialect.name} set operator all variant`)
    }
    parts.push(entry.kind + (entry.all ? " all" : ""), operand(entry.query as Query.Plan.Any))
  }
  const sql = parts.join(" ")
  const projections = flattenSelection(ast.select).map(projectionOf)
  if (state.projection === "server") return { sql, projections }

  // The result aliases are already resolved and must bypass physical casing.
  const outer = { ...state, casing: undefined, sourceNames: undefined }
  const types = resultTypes(ast)
  let mapped = false
  const fields = projections.map(({ alias }, index) => {
    const column = Query.makeExpression({
      ...types[index]!, runtime: undefined, dialect: dialect.name, kind: "scalar"
    }, { kind: "column", tableName: "", columnName: alias })
    const name = dialect.quoteIdentifier(alias)
    const value = dialect.renderExpression(column, outer, dialect, "client")
    const selected = renderSelectSql(value, expressionDriverContext(column, outer, dialect))
    if (selected === name) return name
    mapped = true
    return `${selected} as ${name}`
  })
  return { sql: mapped ? `select ${fields.join(", ")} from (${sql}) as qb_set` : sql, projections }
}

// The PostgreSQL driver infers parameter types from JS numbers before it
// sees our explicit SQL cast, and requires one type for the entire array.
const inferredNumberType = (value: number) =>
  !Number.isSafeInteger(value) ? "float8" : value < -2147483648 || value > 2147483647 ? "int8" : "int4"

const renderPostgresUnnestArray = (
  values: readonly unknown[],
  type: string,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const sample = values.find(value => value !== null)
  if (sample === undefined) {
    // All-null arrays have no inferable element type. Keep the row count
    // bound and let PostgreSQL construct the typed array instead.
    const count = dialect.renderLiteral(values.length, state)
    return `array_fill(cast(null as ${type}), array[cast(${count} as integer)])`
  }
  if (typeof sample === "number") {
    const inferred = inferredNumberType(sample)
    if (values.some(value => typeof value === "number" && inferredNumberType(value) !== inferred)) {
      values = values.map(value => value === null ? null : String(value))
    }
  }
  return `cast(${dialect.renderLiteral(values, state)} as ${type}[])`
}

const renderUnnest = (
  target: Table.AnyTable,
  source: Extract<QueryAst.InsertSourceClause, { kind: "unnest" }>,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const columns = source.values.map(({ columnName, values }) => {
    const column = target[Table.TypeId].fields[columnName]!
    const { dbType, nullable, driverValueMapping } = column.metadata
    const encode = compileDriverEncoder({
      dialect: dialect.name, valueMappings: state.valueMappings,
      dbType, nullable, driverValueMapping, runtimeSchema: column.schema
    })
    const accepts = Schema.is(column.schema)
    const decode = Schema.decodeUnknownSync(column.schema as Schema.Codec<unknown, unknown>)
    const encoded = values.map(value => {
      if (value === null && nullable) return null
      const input = accepts(value) ? value : decode(normalizeDbValue(dbType, value))
      return encode(input, false).sql
    })
    return { dbType, values: encoded }
  })
  if (dialect.name === "postgres") {
    const arrays = columns.map(({ dbType, values }) =>
      renderPostgresUnnestArray(values, postgresParameterType(dbType), state, dialect))
    return `select * from unnest(${arrays.join(", ")})`
  }
  const rows = Array.from({ length: columns[0]?.values.length ?? 0 }, (_, index) =>
    `(${columns.map(({ values }) => dialect.renderLiteral(values[index], state)).join(", ")})`)
  return `values ${rows.join(", ")}`
}

export const renderInsertSource = (
  ast: QueryAst.Ast<Record<string, unknown>, any, "insert">,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const target = ast.into!
  const source = ast.insertSource
  const columns = source?.columns ?? ast.values
  if (!columns?.length) return dialect.name === "mysql" ? "() values ()" : "default values"
  let names = ""
  for (const column of columns) {
    if (names) names += ", "
    names += quoteColumn(typeof column === "string" ? column : column.columnName, state, dialect, target.tableName)
  }
  if (source?.kind === "query") {
    const { sql } = renderNestedQuery(source.query as Query.Plan.Any, state, dialect)
    // SQLite can mistake ON CONFLICT for a join condition. A WHERE on the
    // outer SELECT disambiguates the grammar without changing the source.
    return dialect.name === "sqlite" && ast.conflict
      ? `(${names}) select * from (${sql}) where true`
      : `(${names}) ${sql}`
  }
  if (source?.kind === "unnest") {
    return `(${names}) ${renderUnnest(target.source as Table.AnyTable, source, state, dialect)}`
  }
  // The target determines the column names above. Subqueries in the
  // supplied values resolve their own tables against the renderer defaults.
  const row = (values: readonly QueryAst.AssignmentClause[]) => {
    let sql = "("
    for (let i = 0; i < values.length; i++) {
      if (i) sql += ", "
      sql += dialect.renderExpression(values[i]!.value, state, dialect)
    }
    return sql + ")"
  }
  const rows = source ? source.rows.map(entry => row(entry.values)).join(", ") : row(ast.values!)
  return `(${names}) values ${rows}`
}

// An untyped PostgreSQL SELECT parameter becomes text before an outer query
// can infer its type. Preserve numeric comparisons and dates across that
// boundary, including VALUES sources lowered to UNION ALL. JS numbers use
// float8 to avoid the precision loss of float4 or integral truncation.
export const renderProjectedExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect,
  target?: "client"
): string => {
  const sql = dialect.renderExpression(expression, state, dialect, target)
  if (dialect.name !== "postgres") return sql
  const ast = expressionNode(expression)
  if (ast.kind !== "literal") return sql
  const { kind } = expression[Expression.TypeId].dbType
  if (typeof ast.value === "number" && (kind === "real" || kind === "float8")) return `cast(${sql} as float8)`
  if (ast.value instanceof Date && kind === "timestamp") return `cast(${sql} as timestamp)`
  return sql
}

type StatementAst = QueryAst.Ast<Record<string, unknown>, string, QueryAst.QueryStatement>

// An explicit aggregate fragment groups rows even though it cannot take OVER.
const groupsRows = (node: ExpressionNode) => "aggregateCall" in node ? node.aggregateCall : isAggregateCall(node)

// EXCLUDED is a pseudo-row and does not appear in table dependencies.
const referencesExcluded = (value: Expression.Any): boolean => {
  let found = false
  const inspect = (_: Expression.Any, node: ExpressionNode) => { found ||= node.kind === "excluded" }
  expressionWalker(inspect, query => query.visitQuery(query.plan, {
    expression: (_, child, node) => inspect(child, node)
  }))(value)
  return found
}

// HAVING and aggregate ORDER BY expressions can turn a plain SELECT into
// a grouped query, as can subqueries aggregating only this SELECT's columns.
export const validateGrouping = (ast: StatementAst, fields: readonly FlattenedProjection[]): void => {
  const local = (name: string) => ast.kind !== "select" || name === ast.from?.tableName || ast.joins.some(join => join.tableName === name)
  const correlated = (subquery: Subquery, check?: (value: Expression.Any) => void): boolean => {
    let grouped = false
    subquery.visitQuery(subquery.plan, {
      expression(scope, value, node, windowCall) {
        const shadowed = (name: string) => {
          for (let owner: QueryScope | undefined = scope; owner; owner = owner.parent) {
            if (owner.aliases.has(name)) return true
          }
          return false
        }
        if (node.kind === "column") {
          if (check && !shadowed(node.tableName)) check(value)
        } else if (!windowCall && groupsRows(node)) {
          // The nearest referenced scope owns the aggregate, including
          // references in its FILTER and ORDER BY. Its operands are grouped.
          const names = Object.keys(value[Expression.TypeId].dependencies)
          if (names.some(local) && !names.some(shadowed) || !names.length && ast.conflict && referencesExcluded(value)) {
            grouped = true
            check?.(value)
            return false
          }
        }
      }
    })
    return grouped
  }
  const groupedInput = (node: ExpressionNode): boolean => {
    let found = false
    expressionChildren(node, child => {
      if (child) found ||= containsAggregate(child)
    }, subquery => { found ||= correlated(subquery) })
    return found
  }
  const containsAggregate = (value: Expression.Any): boolean => {
    const node = expressionNode(value)
    if (node.kind === "column" || node.kind === "literal") return false
    if (groupsRows(node)) {
      const names = Object.keys(value[Expression.TypeId].dependencies)
      return !names.length || names.some(local)
    }
    if (node.kind === "window" && node.function === "over" && node.value) {
      return groupedInput(expressionNode(node.value)) || node.partitionBy.some(containsAggregate) ||
        node.orderBy.some(term => containsAggregate(term.value))
    }
    return groupedInput(node)
  }
  const sourceAggregate = ({ source }: QueryAst.FromClause | QueryAst.JoinClause): boolean => {
    const entry = structuredSource(source)
    if (entry?.kind === "tableFunction") return entry.args.some(containsAggregate)
    return entry?.kind === "lateral" && correlated({ plan: entry.plan, visitQuery })
  }
  if (ast.from && sourceAggregate(ast.from) || ast.joins.some(sourceAggregate)) {
    throw new TypeError("A LATERAL source or table function cannot aggregate its containing SELECT in FROM")
  }
  if (ast.where.some(({ predicate }) => containsAggregate(predicate)) ||
    ast.joins.some(({ on }) => on && containsAggregate(on)) || ast.groupBy.some(containsAggregate) ||
    ast.limit && containsAggregate(ast.limit) || ast.offset && containsAggregate(ast.offset)) {
    throw new TypeError("Aggregates are not allowed in WHERE, JOIN ON, GROUP BY, LIMIT or OFFSET")
  }
  if (ast.kind !== "select") {
    // A write has no grouping level. A nested SELECT can still own its own aggregate.
    const conflict = ast.conflict
    const target = conflict?.target
    const assignment = ({ value }: QueryAst.AssignmentClause) => containsAggregate(value)
    if (ast.merge) {
      const { on, whenMatched, whenNotMatched } = ast.merge
      if (containsAggregate(on) || whenMatched?.predicate && containsAggregate(whenMatched.predicate) ||
          whenNotMatched?.predicate && containsAggregate(whenNotMatched.predicate) ||
          whenMatched?.kind === "update" && whenMatched.values.some(assignment) || whenNotMatched?.values.some(assignment)) {
        throw new TypeError("Aggregates are not allowed in MERGE predicates or assignments")
      }
    }
    if (fields.some(({ expression }) => expression[Expression.TypeId].kind !== "scalar" || containsAggregate(expression)) ||
        ast.set?.some(assignment) || ast.values?.some(assignment) || conflict?.values?.some(assignment) ||
        conflict?.where && containsAggregate(conflict.where) ||
        target?.kind === "columns" && target.where && containsAggregate(target.where)) {
      throw new TypeError("Aggregates are not allowed in write assignments or RETURNING")
    }
    return
  }
  if (!ast.groupBy.length && !ast.having.length &&
    !fields.some(({ expression }) => containsAggregate(expression)) &&
    !ast.distinctOn?.some(containsAggregate) &&
    !ast.orderBy.some(({ value }) => containsAggregate(value))) return
  const keys = new Set(ast.groupBy.map(groupingKeyOfExpression))
  const check = (value: Expression.Any | undefined): void => {
    if (!value) return
    const node = expressionNode(value)
    if (groupsRows(node)) {
      // An aggregate in an argument can belong to a different SELECT.
      if (groupedInput(node) || (isAggregateCall(node) && "value" in node && node.value[Expression.TypeId].kind === "window")) {
        throw new TypeError("Nested aggregates require a window or subquery")
      }
      return
    }
    if (node.kind === "window" && node.function === "over" && node.value) {
      // The outer call is a window function, allowing an aggregate argument.
      const call = expressionNode(node.value)
      if ("modifiers" in call && call.modifiers?.filter && containsAggregate(call.modifiers.filter)) {
        throw new TypeError("Aggregates are not allowed in FILTER")
      }
      expressionChildren(call, check, () => {})
      node.partitionBy.forEach(check)
      for (const term of node.orderBy) check(term.value)
      return
    }
    if (keys.size && keys.has(groupingKeyOfExpression(value))) return
    if (node.kind === "column") {
      if (!local(node.tableName)) return
      throw new Error(`Column '${node.tableName}.${node.columnName}' must appear in GROUP BY or an aggregate`)
    }
    expressionChildren(node, check, subquery => correlated(subquery, check))
  }
  for (const { expression } of fields) check(expression)
  for (const item of ast.distinctOn ?? []) check(item)
  for (const { predicate } of ast.having) check(predicate)
  for (const { value } of ast.orderBy) check(value)
}

export const renderSelectionList = (
  ast: StatementAst,
  state: RenderState,
  dialect: SqlDialect
): RenderedAst => {
  const fields = flattenSelection(ast.select)
  validateGrouping(ast, fields)
  return renderFields(fields, state, dialect)
}

const renderFields = (
  flattened: readonly FlattenedProjection[],
  state: RenderState,
  dialect: SqlDialect
): RenderedAst => {
  const projections: Projection[] = []
  const client = state.projection !== "server"
  let sql = ""
  for (const field of flattened) {
    projections.push(projectionOf(field))
    const { expression, alias } = field
    const value = renderProjectedExpression(expression, state, dialect, client ? "client" : undefined)
    // Driver transport belongs only at the result boundary. Derived columns,
    // views and insert-select rows must retain database-native values.
    const selected = client ? renderSelectSql(value, expressionDriverContext(expression, state, dialect)) : value
    if (sql) sql += ", "
    sql += selected + " as " + dialect.quoteIdentifier(alias)
  }
  return { sql, projections }
}

export const renderSelectClauses = (
  ast: StatementAst,
  state: RenderState,
  dialect: SqlDialect
): string => {
  let sql = ""
  if (ast.from) {
    sql += " from " + dialect.renderSourceReference(ast.from.source, ast.from.tableName, ast.from.baseTableName, state, dialect)
  }
  for (const join of ast.joins) {
    const source = dialect.renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)
    sql += ` ${join.kind} join ${source}`
    if (join.kind !== "cross") sql += " on " + dialect.renderExpression(join.on!, state, dialect)
  }
  for (let i = 0; i < ast.where.length; i++) {
    sql += (i ? " and " : " where ") + dialect.renderExpression(ast.where[i]!.predicate, state, dialect)
  }
  for (let i = 0; i < ast.groupBy.length; i++) {
    sql += (i ? ", " : " group by ") + dialect.renderExpression(ast.groupBy[i]!, state, dialect)
  }
  for (let i = 0; i < ast.having.length; i++) {
    sql += (i ? " and " : " having ") + dialect.renderExpression(ast.having[i]!.predicate, state, dialect)
  }
  for (let i = 0; i < ast.orderBy.length; i++) {
    const item = ast.orderBy[i]!
    sql += (i ? ", " : " order by ") + dialect.renderExpression(item.value, state, dialect) + " " + item.direction
  }
  if (ast.limit) sql += " limit " + dialect.renderExpression(ast.limit, state, dialect)
  else if (ast.offset && dialect.name === "mysql") sql += " limit 18446744073709551615"
  else if (ast.offset && dialect.name === "sqlite") sql += " limit -1"
  if (ast.offset) sql += " offset " + dialect.renderExpression(ast.offset, state, dialect)
  return sql
}

// PostgreSQL and standard mutations, plus single-table scalar updates on all engines.
export const renderMutation = (ast: StatementAst, state: RenderState, dialect: SqlDialect): string => {
  const target = ast.target!
  const table = dialect.renderSourceReference(target.source, target.tableName, target.baseTableName, state, dialect)
  const update = ast.kind === "update"
  const from = update ? ast.fromSources : undefined
  if (dialect.name === "standard" && ((ast.targets?.length ?? 0) > 1 || from?.length || ast.joins.length)) {
    throw new Error("Unsupported standard joined mutation")
  }
  let sql = (update ? "update " : "delete from ") + table
  if (update) {
    sql += " set "
    for (let i = 0; i < ast.set!.length; i++) {
      const entry = ast.set![i]!
      if (i) sql += ", "
      sql += quoteColumn(entry.columnName, state, dialect, target.tableName) + " = " +
        dialect.renderExpression(entry.value, state, dialect)
    }
  }
  if (from?.length || ast.joins.length) {
    sql += update ? " from " : " using "
    const sources = from?.length ? [...from, ...ast.joins] : ast.joins
    sql += sources.map(source =>
      dialect.renderSourceReference(source.source, source.tableName, source.baseTableName, state, dialect)
    ).join(", ")
  }
  let separator = " where "
  for (const join of ast.joins) {
    if (join.kind === "cross" || !join.on) continue
    sql += separator + dialect.renderExpression(join.on, state, dialect)
    separator = " and "
  }
  for (const term of ast.where) {
    sql += separator + dialect.renderExpression(term.predicate, state, dialect)
    separator = " and "
  }
  return sql
}

// All admitted expressions have common SQL syntax. These clauses emit each
// parameter exactly once, in SQL order, with no fragments to reorder.
export const simpleRenderer = (engine: SqlDialect) => {
  const dialect: SqlDialect = {
    ...engine,
    renderExpression: renderCommonExpression,
    renderSourceReference: renderPhysicalTable
  }
  return (plan: Query.Plan.Any, fields: readonly FlattenedProjection[] | undefined = simpleFields(plan, dialect.name)) => {
    if (!fields) return
    const ast = Query.getAst(plan)
    const state: RenderState = {
      params: [], placeholder: dialect.name === "postgres" ? "$" : "?",
      sourceNames: new Map(), ctes: [], cteSources: new Map()
    }
    registerQuerySources(ast, state)
    const selected = renderFields(fields, state, dialect)
    const sql = ast.kind === "update"
      ? renderMutation(ast, state, dialect) + (selected.sql ? " returning " + selected.sql : "")
      : "select " + selected.sql + renderSelectClauses(ast, state, dialect)
    return { sql, projections: selected.projections, params: state.params }
  }
}
