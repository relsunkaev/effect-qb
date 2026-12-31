import * as Expression from "../scalar.js"
import * as Table from "../table-state.js"
import { columnPredicateKey } from "../predicate/runtime.js"
import * as Query from "../query/plan.js"
import { isAggregateCall, type Any as ExpressionNode, type Subquery } from "../expression-ast.js"
import { groupingKeyOfExpression } from "../grouping-key.js"
import { expressionChildren, expressionNode, expressionWalker, structuredSource, visitQuery, type QueryScope } from "../query/visitor.js"
import type * as QueryAst from "../query/ast.js"
import type { RenderState, SqlDialect, RenderedAst } from "../dialect.js"
import { flattenSelection, setProjectionPath, type FlattenedProjection, type Projection } from "../projections.js"
import { assignmentInput } from "../coercion/assignment-input.js"
import { compileDriverEncoder, renderSelectSql } from "../runtime/driver-value-mapping.js"
import { resultTypes } from "../runtime/branch-type.js"
import { expressionDriverContext } from "./common-expression.js"
import { renderNestedQuery, renderSqliteOperand } from "./query-scope.js"
import { quoteColumn } from "./source-context.js"
import { postgresParameterType } from "../datatypes/postgres-type.js"

const selectionProjections = (fields: readonly FlattenedProjection[]): readonly Projection[] =>
  fields.map(({ expression: _, ...projection }) => projection)

export const renderSetQuery: SqlDialect["renderQueryAst"] = (ast, state, dialect) => {
  // Set comparison and deduplication must see database-native values. An
  // operand-specific encoding would also be impossible to undo on a mixed row.
  const operand = (plan: Query.Plan.Any) => dialect.name === "sqlite"
    ? renderSqliteOperand(plan, { ...state, projection: "server" }, dialect).sql
    : `(${renderNestedQuery(plan, state, dialect).sql})`
  const projections = selectionProjections(flattenSelection(ast.select))
  const alignedOperand = (
    plan: Query.Plan.Any, types: QueryAst.SetOperationClause["types"], order?: readonly number[], base = false
  ) => {
    const input = Query.getAst(plan)
    // A nested all-NULL compound is already text by the time PostgreSQL
    // combines it with another query. Cast at the boundary, even if ordered.
    if (!order) {
      if (dialect.name !== "postgres" || input.kind !== "set" ||
        !resultTypes(input).some((field, i) => field.dbType.family === "null" && types[i]!.family !== "null")) {
        return operand(plan)
      }
      order = types.map((_, i) => i)
    }
    // A simple projection can be permuted directly. This keeps recursive
    // references at the top level and preserves inferred parameter types.
    if (input.kind === "select" && !input.groupBy.length && !input.orderBy.length) {
      const fields = flattenSelection(input.select)
      const select: Record<string, Query.SelectionShape> = {}
      for (const i of order) setProjectionPath(select, fields[i]!.path, fields[i]!.expression)
      return operand(Query.updatePlan(plan, { ast: { select }, additionalRequired: [] }))
    }
    // An operand can group or order by ordinal, or contain its own set.
    // Keep it intact and permute its columns in a separate SELECT. Private
    // ordinal names avoid collisions from case folding of explicit aliases.
    const sql = renderNestedQuery(plan, state, dialect).sql
    const names = order.map((_, i) => `c${i}`)
    const inputTypes = resultTypes(input)
    const fields = order.map((i, position) => {
      const target = types[position]!
      const column = dialect.name === "postgres" && inputTypes[i]!.dbType.family === "null" && target.family !== "null"
        ? `cast(${names[i]} as ${postgresParameterType(target)})` : names[i]!
      return base ? `${column} as ${dialect.quoteIdentifier(projections[position]!.alias)}` : column
    }).join(", ")
    if (dialect.name === "sqlite") {
      let alias = "qb_aligned"
      while (sql.toLowerCase().includes(alias)) alias += "_"
      return `select * from (with ${alias}(${names.join(", ")}) as (${sql}) select ${fields} from ${alias})`
    }
    return `(select ${fields} from (${sql}) as qb_aligned(${names.join(", ")}))`
  }
  const parts = [alignedOperand(ast.setBase as Query.Plan.Any, ast.setOperations![0]!.types, undefined, true)]
  for (const entry of ast.setOperations ?? []) {
    if ((dialect.name === "standard" || dialect.name === "sqlite") && entry.all && entry.kind !== "union") {
      throw new Error(`Unsupported ${dialect.name} set operator all variant`)
    }
    parts.push(entry.kind + (entry.all ? " all" : ""),
      alignedOperand(entry.query as Query.Plan.Any, entry.types, entry.order))
  }
  const sql = parts.join(" ")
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
    const input = assignmentInput(dbType, column.schema, nullable)
    const encoded = values.map(value => encode(input(value), false).sql)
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
  const columns = source?.columns ?? ast.values?.map(entry => entry.columnName) ?? []
  if (columns.length === 0) return dialect.name === "mysql" ? "() values ()" : "default values"
  const names = columns.map(column => quoteColumn(column, state, dialect, target.tableName)).join(", ")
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
  const row = (values: readonly QueryAst.AssignmentClause[]) =>
    `(${values.map(entry => dialect.renderExpression(entry.value, state, dialect)).join(", ")})`
  const rows = source ? source.rows.map(entry => row(entry.values)).join(", ") : row(ast.values!)
  return `(${names}) values ${rows}`
}

// An untyped SELECT parameter can become text before an outer query
// can infer its type. In particular, MySQL validates numeric RANGE frames
// before binding the parameters in a derived table. Preserve JS double
// precision for computed columns, including VALUES lowered to UNION ALL.
export const renderProjectedExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect,
  target?: "client"
): string => {
  const sql = dialect.renderExpression(expression, state, dialect, target)
  if (dialect.name !== "postgres" && (dialect.name !== "mysql" || target === "client")) return sql
  const ast = expressionNode(expression)
  if (ast.kind !== "literal") return sql
  const { kind } = expression[Expression.TypeId].dbType
  if (dialect.name === "mysql") {
    return typeof ast.value === "number" && (kind === "real" || kind === "double") ? `cast(${sql} as double)` : sql
  }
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
  const correlated = (subquery: Pick<Subquery, "plan" | "visitQuery">, check?: (value: Expression.Any) => void): boolean => {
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
  const determined = (name: string) => {
    const source = ast.from?.tableName === name ? ast.from.source : ast.joins.find(join => join.tableName === name)?.source
    const base = source as Table.AnyTable | undefined
    const table = base?.[Table.TypeId]
    return table?.primaryKey?.length && table.primaryKey.every(key => keys.has(`column:${columnPredicateKey(name, key)}`)) &&
      !base?.[Table.OptionsSymbol].some(option => option.kind === "primaryKey" && option.deferrable)
  }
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
      if (!local(node.tableName) || determined(node.tableName)) return
      throw new Error(`Column '${node.tableName}.${node.columnName}' must appear in GROUP BY or an aggregate`)
    }
    expressionChildren(node, check, subquery => correlated(subquery, check))
  }
  for (const { expression } of fields) check(expression)
  for (const item of ast.distinctOn ?? []) check(item)
  for (const { predicate } of ast.having) check(predicate)
  for (const { value } of ast.orderBy) check(value)
}

type DistinctOrder = readonly (number | undefined)[]

// ORDER BY and DISTINCT ON resolve a bare output name before an input
// column. Qualified columns must still match the actual projected value.
const validateDistinctOrdering = (
  ast: StatementAst,
  fields: readonly FlattenedProjection[],
  dialect: SqlDialect
): DistinctOrder | undefined => {
  const key = (value: Expression.Any) => {
    const node = expressionNode(value)
    if (node.kind === "column" && !node.tableName) {
      const alias = fields.find(field => field.alias === node.columnName)
      if (alias) return groupingKeyOfExpression(alias.expression)
      const matches = (candidate: Expression.Any) => {
        const input = expressionNode(candidate)
        return input.kind === "column" && input.tableName && input.columnName === node.columnName
      }
      value = fields.find(field => matches(field.expression))?.expression ?? ast.distinctOn?.find(matches) ??
        ast.orderBy.find(term => matches(term.value))?.value ?? value
    }
    return groupingKeyOfExpression(value)
  }
  if (ast.distinctOn?.length) {
    const all = new Set(ast.distinctOn.map(key))
    const missing = new Set(all)
    for (const { value } of ast.orderBy) {
      if (!missing.size) break
      const current = key(value)
      if (!all.has(current)) {
        throw new Error("distinctOn(...) expressions must match the leftmost orderBy(...) expressions")
      }
      missing.delete(current)
    }
    return
  }
  if (dialect.name !== "postgres" && dialect.name !== "mysql") return
  const projected = new Map(fields.map((field, index) => [groupingKeyOfExpression(field.expression), index + 1]))
  const slots: (number | undefined)[] = []
  for (const { value } of ast.orderBy) {
    const slot = projected.get(key(value))
    slots.push(slot)
    if (slot !== undefined) continue
    if (dialect.name === "postgres") {
      throw new TypeError("SELECT DISTINCT requires each ORDER BY expression to be selected")
    }
    // An ORDER BY calculation may reference only projected local columns.
    // A correlated SELECT contributes its outer references, not its own rows.
    const check = (child: Expression.Any, node: ExpressionNode, scope?: QueryScope) => {
      if (node.kind !== "column") return
      for (; scope; scope = scope.parent) if (scope.aliases.has(node.tableName)) return
      if ((!node.tableName || ast.from?.tableName === node.tableName || ast.joins.some(join => join.tableName === node.tableName)) &&
        !projected.has(key(child))) {
        throw new TypeError("SELECT DISTINCT requires ORDER BY columns to be selected")
      }
    }
    expressionWalker((child, node) => check(child, node), subquery => {
      subquery.visitQuery(subquery.plan, { expression: (scope, child, node) => check(child, node, scope) })
    })(value)
  }
  return slots
}

export const renderSelectionList = (
  ast: StatementAst,
  state: RenderState,
  dialect: SqlDialect
): RenderedAst & { readonly distinctOrder?: DistinctOrder } => {
  const flattened = flattenSelection(ast.select)
  if (ast.kind === "select" && !flattened.length && (dialect.name === "sqlite" || dialect.name === "mysql")) {
    throw new TypeError("SELECT requires at least one field in this dialect")
  }
  const slots = ast.distinct && ast.orderBy.length ? validateDistinctOrdering(ast, flattened, dialect) : undefined
  const mapped = slots && new Set<number>()
  validateGrouping(ast, flattened)
  const projections = selectionProjections(flattened)
  const sql = flattened.map(({ expression, alias }, index) => {
    const value = renderProjectedExpression(expression, state, dialect, state.projection === "server" ? undefined : "client")
    // Driver transport belongs only at the result boundary. Derived columns,
    // views and insert-select rows must retain database-native values.
    const selected = state.projection === "server" ? value
      : renderSelectSql(value, expressionDriverContext(expression, state, dialect))
    if (selected !== value) mapped?.add(index + 1)
    return `${selected} as ${dialect.quoteIdentifier(alias)}`
  }).join(", ")
  // A mapped output (e.g. upper(label)) no longer matches its source column
  // in a plain DISTINCT. Sort by the projection only for rewritten terms.
  if (mapped?.size && slots) {
    return { sql, projections, distinctOrder: slots.map(slot => slot && mapped.has(slot) ? slot : undefined) }
  }
  return { sql, projections }
}

export const renderSelectClauses = (
  ast: QueryAst.Ast<Record<string, unknown>, any, QueryAst.QueryStatement>,
  state: RenderState,
  dialect: SqlDialect,
  distinctOrder?: DistinctOrder
): readonly string[] => {
  const clauses: string[] = []
  if (ast.from) {
    clauses.push(`from ${dialect.renderSourceReference(ast.from.source, ast.from.tableName, ast.from.baseTableName, state, dialect)}`)
  }
  for (const join of ast.joins) {
    const source = dialect.renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)
    clauses.push(
      join.kind === "cross"
        ? `cross join ${source}`
        : `${join.kind} join ${source} on ${dialect.renderExpression(join.on!, state, dialect)}`
    )
  }
  if (ast.where.length > 0) {
    clauses.push(`where ${ast.where.map((entry: QueryAst.WhereClause) => dialect.renderExpression(entry.predicate, state, dialect)).join(" and ")}`)
  }
  if (ast.groupBy.length > 0) {
    clauses.push(`group by ${ast.groupBy.map((value: QueryAst.Ast["groupBy"][number]) => dialect.renderExpression(value, state, dialect)).join(", ")}`)
  }
  if (ast.having.length > 0) {
    clauses.push(`having ${ast.having.map((entry: QueryAst.HavingClause) => dialect.renderExpression(entry.predicate, state, dialect)).join(" and ")}`)
  }
  if (ast.orderBy.length > 0) {
    clauses.push(`order by ${ast.orderBy.map((entry: QueryAst.OrderByClause, index) => {
      // Render even when using an ordinal so the original binding is validated.
      const sql = dialect.renderExpression(entry.value, state, dialect)
      return `${distinctOrder?.[index] ?? sql} ${entry.direction}`
    }).join(", ")}`)
  }
  for (const operand of [ast.limit, ast.offset]) {
    if (!operand) continue
    const state = operand[Expression.TypeId]
    if (state.kind !== "scalar" || Object.keys(state.dependencies).some(name =>
      name === ast.from?.tableName || ast.joins.some(join => join.tableName === name))) {
      throw new TypeError("LIMIT and OFFSET cannot depend on the current row")
    }
    const node = expressionNode(operand)
    if (dialect.name === "mysql" && node.kind !== "literal" && node.kind !== "parameter") {
      throw new TypeError("MySQL LIMIT and OFFSET require parameters or integer literals")
    }
    if (node.kind === "literal" && typeof node.value === "number" && !Number.isFinite(node.value)) {
      throw new RangeError("Expected a finite numeric value")
    }
    if (node.kind === "literal" && typeof node.value === "number" &&
      (!Number.isSafeInteger(node.value) || dialect.name !== "sqlite" && node.value < 0)) {
      throw new RangeError("Invalid LIMIT or OFFSET for this dialect")
    }
  }
  if (ast.limit) {
    clauses.push(`limit ${dialect.renderExpression(ast.limit, state, dialect)}`)
  } else if (ast.offset && dialect.name === "mysql") {
    clauses.push("limit 18446744073709551615")
  } else if (ast.offset && dialect.name === "sqlite") {
    clauses.push("limit -1")
  }
  if (ast.offset) {
    clauses.push(`offset ${dialect.renderExpression(ast.offset, state, dialect)}`)
  }
  return clauses
}
