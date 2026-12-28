import * as Schema from "effect/Schema"
import * as Expression from "../scalar.js"
import * as Table from "../table.js"
import type * as Query from "../query/plan.js"
import { expressionNode } from "../query/visitor.js"
import type * as QueryAst from "../query/ast.js"
import type { RenderState, SqlDialect, RenderedAst } from "../dialect.js"
import { flattenSelection, type FlattenedProjection, type Projection } from "../projections.js"
import { compileDriverEncoder, renderSelectSql } from "../runtime/driver-value-mapping.js"
import { normalizeDbValue } from "../runtime/normalize.js"
import { expressionDriverContext } from "./common-expression.js"
import { renderNestedQuery, renderSqliteOperand } from "./query-scope.js"
import { quoteColumn, stateWithTableCasing } from "./source-context.js"
import { postgresParameterType } from "../datatypes/postgres-type.js"

const selectionProjections = (fields: readonly FlattenedProjection[]): readonly Projection[] =>
  fields.map(({ path, alias }) => ({ path, alias }))

export const renderSetQuery: SqlDialect["renderQueryAst"] = (ast, state, dialect) => {
  const operand = (plan: Query.Plan.Any) => dialect.name === "sqlite"
    ? renderSqliteOperand(plan, state, dialect).sql
    : `(${renderNestedQuery(plan, state, dialect, state.projection).sql})`
  const parts = [operand(ast.setBase as Query.Plan.Any)]
  for (const entry of ast.setOperations ?? []) {
    if ((dialect.name === "standard" || dialect.name === "sqlite") && entry.all && entry.kind !== "union") {
      throw new Error(`Unsupported ${dialect.name} set operator all variant`)
    }
    parts.push(entry.kind + (entry.all ? " all" : ""), operand(entry.query as Query.Plan.Any))
  }
  return { sql: parts.join(" "), projections: selectionProjections(flattenSelection(ast.select)) }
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
  const context = stateWithTableCasing(state, target.source)
  const row = (values: readonly QueryAst.AssignmentClause[]) =>
    `(${values.map(entry => dialect.renderExpression(entry.value, context, dialect)).join(", ")})`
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
  dialect: SqlDialect
): string => {
  const sql = dialect.renderExpression(expression, state, dialect)
  if (dialect.name !== "postgres") return sql
  const ast = expressionNode(expression)
  if (ast.kind !== "literal") return sql
  const { kind } = expression[Expression.TypeId].dbType
  if (typeof ast.value === "number" && (kind === "real" || kind === "float8")) return `cast(${sql} as float8)`
  if (ast.value instanceof Date && kind === "timestamp") return `cast(${sql} as timestamp)`
  return sql
}

export const renderSelectionList = (
  selection: Record<string, unknown>,
  state: RenderState,
  dialect: SqlDialect
): RenderedAst => {
  const flattened = flattenSelection(selection)
  const projections = selectionProjections(flattened)
  const sql = flattened.map(({ expression, alias }) => {
    const value = renderProjectedExpression(expression, state, dialect)
    // Driver transport belongs only at the result boundary. Derived columns,
    // views and insert-select rows must retain database-native values.
    const selected = state.projection === "server" ? value
      : renderSelectSql(value, expressionDriverContext(expression, state, dialect))
    return `${selected} as ${dialect.quoteIdentifier(alias)}`
  }).join(", ")
  return {
    sql,
    projections
  }
}

export const renderSelectClauses = (
  ast: QueryAst.Ast<Record<string, unknown>, any, QueryAst.QueryStatement>,
  state: RenderState,
  dialect: SqlDialect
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
    clauses.push(`order by ${ast.orderBy.map((entry: QueryAst.OrderByClause) => `${dialect.renderExpression(entry.value, state, dialect)} ${entry.direction}`).join(", ")}`)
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
