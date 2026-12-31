import { fitsInteger, literalNumber } from "../coercion/number.js"
import { renderProjectedExpression } from "./common-query.js"
import * as Casing from "../casing.js"
import type { AnyColumnDefinition } from "../column-state.js"
import * as Query from "../query/plan.js"
import { isExpressionValue } from "../query/is-expression.js"
import { renderNestedQuery } from "./query-scope.js"
import * as Expression from "../scalar.js"
import * as ExpressionAst from "../expression-ast.js"
import type { RenderState, SqlDialect } from "../dialect.js"
import { renderWindowFrame } from "../window-renderer.js"
import { renderCustomSql } from "../custom-sql-renderer.js"
import { assertInsertColumn } from "../query/mutations.js"
import { quoteColumn, casedTableReferenceName, stateWithTableCasing } from "./source-context.js"
import { isDomain } from "../datatypes/guards.js"
import { isJsonDbType } from "../runtime/driver-value-mapping.js"

export const isJsonExpression = (value: unknown): value is Expression.Any =>
  isExpressionValue(value) && isJsonDbType(value[Expression.TypeId].dbType)

export const isJsonb = (dbType: Expression.DbType.Any): boolean =>
  isDomain(dbType) ? isJsonb(dbType.base)
    : dbType.kind === "jsonb" || ("variant" in dbType && dbType.variant === "jsonb")

export const expectValueExpression = (
  _functionName: string,
  value: unknown
): Expression.Any => value as Expression.Any

export const expectBinaryExpressions = (
  _functionName: string,
  left: unknown,
  right: unknown
): readonly [Expression.Any, Expression.Any] => [left as Expression.Any, right as Expression.Any]

export const numericOperators = { add: "+", subtract: "-", multiply: "*", divide: "/", modulo: "%" }
export const comparisonOperators = { eq: "=", neq: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" }

export const renderBinaryExpression = (
  functionName: string,
  operator: string,
  left: unknown,
  right: unknown,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const [leftExpression, rightExpression] = expectBinaryExpressions(functionName, left, right)
  return `(${dialect.renderExpression(leftExpression, state, dialect)} ${operator} ${dialect.renderExpression(rightExpression, state, dialect)})`
}

export const renderSubqueryExpressionPlan = (
  plan: Query.Plan.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const statement = Query.getQueryState(plan).statement
  if (statement !== "select" && statement !== "set") {
    throw new Error("subquery expressions only accept select-like query plans")
  }
  return renderNestedQuery(plan, state, dialect).sql
}

/** Render in SQL order so positional parameters follow the call, ordering, then FILTER. */
export const renderAggregate = (
  name: string,
  args: readonly string[],
  modifiers: ExpressionAst.AggregateModifiers | undefined,
  state: RenderState,
  dialect: SqlDialect
) => {
  let sql = `${name}(${modifiers?.distinct ? "distinct " : ""}${args.join(", ")}`
  if (modifiers?.orderBy) {
    sql += " order by " + modifiers.orderBy.map(({ value, direction, argument }) => {
      // DISTINCT can reuse the SQL of an argument, but its order key must
      // still bind to the same source. Only columns qualify for reuse.
      const key = dialect.renderExpression(value, state, dialect)
      return `${argument === undefined ? key : args[argument]} ${direction}`
    }).join(", ")
  }
  return sql + ")" + renderFilter(modifiers, state, dialect)
}

/** Arguments bind before PARTITION BY, ORDER BY, and the frame. */
export const renderWindow = (
  ast: ExpressionAst.WindowNode,
  state: RenderState,
  dialect: SqlDialect,
  argument: (value: Expression.Any, role: "value" | "offset" | "default") => string =
    value => dialect.renderExpression(value, state, dialect)
): string => {
  let call: string
  switch (ast.function) {
    case "rowNumber":
      call = "row_number()"
      break
    case "rank":
      call = "rank()"
      break
    case "denseRank":
      call = "dense_rank()"
      break
    case "over":
      call = argument(ast.value!, "value")
      break
    case "lag":
    case "lead": {
      const args = [argument(ast.value!, "value")]
      if (ast.offset !== undefined) args.push(argument(ast.offset, "offset"))
      if (ast.defaultValue !== undefined) args.push(argument(ast.defaultValue, "default"))
      call = `${ast.function}(${args.join(", ")})`
      break
    }
    case "firstValue":
      call = `first_value(${argument(ast.value!, "value")})`
      break
    case "lastValue":
      call = `last_value(${argument(ast.value!, "value")})`
      break
    default:
      throw new Error("Unsupported expression for SQL rendering")
  }
  const clauses: string[] = []
  if (ast.partitionBy.length > 0) {
    clauses.push(`partition by ${ast.partitionBy.map(value => dialect.renderExpression(value, state, dialect)).join(", ")}`)
  }
  if (ast.orderBy.length > 0) {
    clauses.push(`order by ${ast.orderBy.map(entry =>
      `${dialect.renderExpression(entry.value, state, dialect)} ${entry.direction}`
    ).join(", ")}`)
  }
  if (ast.frame !== undefined) clauses.push(renderWindowFrame(ast.frame))
  return `${call} over (${clauses.join(" ")})`
}

export const renderFilter = (
  modifiers: ExpressionAst.AggregateModifiers | undefined, state: RenderState, dialect: SqlDialect
) => modifiers?.filter ? ` filter (where ${dialect.renderExpression(modifiers.filter, state, dialect)})` : ""

const renderBranch = (
  value: Expression.Any, result: Expression.Any, state: RenderState, dialect: SqlDialect
) => {
  const n = literalNumber(value)
  return n !== undefined && fitsInteger(n, result[Expression.TypeId].dbType.kind)
    ? dialect.renderExpression(value, state, dialect)
    : renderProjectedExpression(value, state, dialect)
}

// A column can come from a separately built definition of the same table.
// Compare the storage descriptor, nullability and decoded schema before
// allowing its decoder to interpret a value from that binding.
const compatibleColumn = (fields: object, name: string, expression: Expression.Any): boolean => {
  const field = (fields as Record<string, AnyColumnDefinition>)[name]!
  if (!field.metadata) return true // view projections retain their exact AST nodes
  const { dbType, nullable } = field.metadata
  // A projection can impose a stricter result codec than its source column.
  // JSON proxies interpret missing string properties as paths.
  const original = Object.hasOwn(expression, "__effect_qb_column_input__")
    ? (expression as { readonly __effect_qb_column_input__?: Expression.Any }).__effect_qb_column_input__ : undefined
  const input = (original ?? expression)[Expression.TypeId]
  return (input.dbType === dbType || input.dbType.kind === dbType.kind && input.dbType.dialect === dbType.dialect) &&
    input.nullability === (nullable ? "maybe" : "never") &&
    (!input.runtimeSchema || input.runtimeSchema.ast === field.schema.ast || String(input.runtimeSchema.ast) === String(field.schema.ast))
}

/** Shared AST traversal; nested expressions retain the selected dialect owner. */
export const renderCommonExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  switch (ast.kind) {
    case "excluded": {
      if (!state.excludedTarget) throw new Error("excluded(...) is only supported inside insert conflict handlers")
      assertInsertColumn(state.excludedTarget, ast, state.casing)
      // Only this identifier inherits target casing. A correlated subquery
      // must render its own tables with the original renderer settings.
      const column = quoteColumn(ast.columnName, stateWithTableCasing(state, state.excludedTarget), dialect)
      if (dialect.name !== "mysql") return `excluded.${column}`
      // An unqualified VALUES(column) can bind to a local subquery column
      // and silently yield NULL instead of the incoming value.
      const target = state.root ? dialect.quoteIdentifier(casedTableReferenceName(ast.tableName, state)) + "." : ""
      return `values(${target}${column})`
    }
    case "column": {
      const source = state.sourceNames?.get(ast.tableName)
      const table = source?.physical
      if (source && (source.shadowed || ast.baseTableName !== table?.baseName ||
        (table ? (!state.rowLocalColumns && ast.schemaName !== table.schemaName) || !Object.hasOwn(table.fields, ast.columnName) ||
          (!state.rowLocalColumns && (!Casing.sameColumnNames(ast, table, state.casing) ||
            !compatibleColumn(table.fields, ast.columnName, expression) || source.projected && !source.projected.has(ast)))
          : !source.projected?.has(ast)))) {
        throw new TypeError(`Column '${ast.tableName}.${ast.columnName}' does not belong to the bound table`)
      }
      return state.rowLocalColumns || ast.tableName.length === 0
        ? quoteColumn(ast.columnName, state, dialect, ast.tableName)
        : `${dialect.quoteIdentifier(casedTableReferenceName(ast.tableName, state))}.${quoteColumn(ast.columnName, state, dialect, ast.tableName)}`
    }
    case "parameter":
    case "literal":
      if (ast.kind === "literal" && ast.encodingFailure) throw ast.encodingFailure.cause
      if (typeof ast.value === "number" && !Number.isFinite(ast.value)) {
        throw new Error("Expected a finite numeric value")
      }
      if ((ast.value !== null || expression[Expression.TypeId].nullability === "never") &&
          isJsonDbType(expression[Expression.TypeId].dbType)) {
        const parameter = dialect.renderLiteral(ast.value, state, expressionDriverContext(expression, state, dialect))
        return dialect.name === "sqlite" ? `json(${parameter})`
          : `cast(${parameter} as ${dialect.name === "postgres" && isJsonb(expression[Expression.TypeId].dbType) ? "jsonb" : "json"})`
      }
      return dialect.renderLiteral(ast.value, state, expressionDriverContext(expression, state, dialect))
    case "customSql":
      if (ast.aggregateCall && ast.modifiers) {
        const [name, ...args] = ast.values
        if (!name || Expression.TypeId in name) throw new TypeError("Missing aggregate identifier")
        return renderAggregate(name.parts.map(part => dialect.quoteIdentifier(part)).join("."),
          args.length ? args.map(arg => dialect.renderExpression(arg as Expression.Any, state, dialect)) : ["*"],
          ast.modifiers, state, dialect)
      }
      return renderCustomSql(ast, state, dialect, dialect.renderExpression)
    case "eq":
    case "neq":
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return renderBinaryExpression(ast.kind, comparisonOperators[ast.kind], ast.left, ast.right, state, dialect)
    case "like":
      return renderBinaryExpression("like", "like", ast.left, ast.right, state, dialect)
    case "isNull":
      return `(${dialect.renderExpression(expectValueExpression("isNull", ast.value), state, dialect)} is null)`
    case "isNotNull":
      return `(${dialect.renderExpression(expectValueExpression("isNotNull", ast.value), state, dialect)} is not null)`
    case "not":
      return `(not ${dialect.renderExpression(expectValueExpression("not", ast.value), state, dialect)})`
    case "upper":
      return `upper(${dialect.renderExpression(expectValueExpression("upper", ast.value), state, dialect)})`
    case "lower":
      return `lower(${dialect.renderExpression(expectValueExpression("lower", ast.value), state, dialect)})`
    case "count":
    case "max":
    case "min":
      return renderAggregate(ast.kind, [dialect.renderExpression(ast.value, state, dialect)], ast.modifiers, state, dialect)
    case "and":
      return `(${ast.values.map((value: Expression.Any) => dialect.renderExpression(value, state, dialect)).join(" and ")})`
    case "or":
      return `(${ast.values.map((value: Expression.Any) => dialect.renderExpression(value, state, dialect)).join(" or ")})`
    case "coalesce":
      return `coalesce(${ast.values.map((value: Expression.Any) => renderBranch(value, expression, state, dialect)).join(", ")})`
    case "in":
      return `(${dialect.renderExpression(ast.values[0]!, state, dialect)} in (${ast.values.slice(1).map((value: Expression.Any) => dialect.renderExpression(value, state, dialect)).join(", ")}))`
    case "notIn":
      return `(${dialect.renderExpression(ast.values[0]!, state, dialect)} not in (${ast.values.slice(1).map((value: Expression.Any) => dialect.renderExpression(value, state, dialect)).join(", ")}))`
    case "between":
      return `(${dialect.renderExpression(ast.values[0]!, state, dialect)} between ${dialect.renderExpression(ast.values[1]!, state, dialect)} and ${dialect.renderExpression(ast.values[2]!, state, dialect)})`
    case "concat":
      return dialect.renderConcat(ast.values.map((value: Expression.Any) => dialect.renderExpression(value, state, dialect)))
    case "case":
      return `case ${ast.branches.map((branch) =>
        `when ${dialect.renderExpression(branch.when, state, dialect)} then ${renderBranch(branch.then, expression, state, dialect)}`
      ).join(" ")} else ${renderBranch(ast.else, expression, state, dialect)} end`
    case "exists":
      return `exists (${renderSubqueryExpressionPlan(ast.plan, state, dialect)})`
    case "scalarSubquery":
      return `(${renderSubqueryExpressionPlan(ast.plan, state, dialect)})`
    case "inSubquery":
      return `(${dialect.renderExpression(expectValueExpression("inSubquery", ast.left), state, dialect)} in (${renderSubqueryExpressionPlan(ast.plan, state, dialect)}))`
  }
  throw new Error("Unsupported expression for SQL rendering")
}

export const expressionDriverContext = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
) => ({
  dialect: dialect.name,
  valueMappings: state.valueMappings,
  dbType: expression[Expression.TypeId].dbType,
  nullable: expression[Expression.TypeId].nullability !== "never",
  runtimeSchema: expression[Expression.TypeId].runtimeSchema,
  driverValueMapping: expression[Expression.TypeId].driverValueMapping
})
