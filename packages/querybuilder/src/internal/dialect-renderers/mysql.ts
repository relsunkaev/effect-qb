import { mysqlExpressionDefault } from "../ddl-validation.js"
import { expressionNode } from "../query/visitor.js"
import { renderJsonDocument, unsupportedJsonFeature, extractJsonBase, isJsonPathValue, extractJsonPathSegments, extractJsonKeys, extractJsonValue, renderJsonPathSegment } from "../json/renderer.js"
import { renderProjectedExpression, renderSelectClauses, renderSelectionList, renderSetQuery, renderInsertSource } from "./common-query.js"
import { renderNestedQuery, scopedQuery } from "./query-scope.js"
import { isJsonExpression, expressionDriverContext, renderAggregate, renderWindow, numericOperators, comparisonOperators, renderCommonExpression, expectValueExpression, expectBinaryExpressions, renderBinaryExpression, renderSubqueryExpressionPlan } from "./common-expression.js"
import { renderPhysicalTable, casingForTable, casedTableReferenceName, quoteColumn, renderReferenceTable, quoteReferenceColumn } from "./source-context.js"
import { isArray } from "../datatypes/guards.js"

import { isExpressionValue } from "../query/is-expression.js"
import type * as Query from "../query/plan.js"
import * as Expression from "../scalar.js"
import * as Table from "../table-state.js"
import type * as QueryAst from "../query/ast.js"
import { isParameter } from "../parameter.js"
import { sqlText, renderDbTypeName, type RenderState, type RenderValueContext, type SqlDialect } from "../dialect.js"
import { renderPortableDatatypeCastType, renderPortableDatatypeDdlType } from "../datatypes/matrix.js"
import * as ExpressionAst from "../expression-ast.js"
import type * as JsonPath from "../json/path.js"
import { renderMysqlMutationLockMode, renderSelectLockMode } from "../query/modifiers.js"
import { expectConflictClause } from "../query/mutations.js"
import { expectDdlClauseKind, expectTruncateClause, normalizeStatementFlag, normalizeStatementIdentifier, renderTransactionIsolationLevel } from "../query/statements.js"
import {
  renderJsonSelectSql,
  toDriverValue
} from "../runtime/driver-value-mapping.js"
import type { Projection } from "../projections.js"
import * as SchemaExpression from "../schema-expression-value.js"
import { renderReferentialAction, validateOptions, type DdlExpressionLike, type TableOptionSpec } from "../table-options.js"
import * as Casing from "../casing.js"

const renderDbType = (
  dialect: SqlDialect,
  dbType: Expression.DbType.Any
): string => {
  return renderDbTypeName(renderPortableDatatypeDdlType(dialect.name, dbType.kind) ?? dbType.kind)
}

export const renderCastType = (
  dialect: SqlDialect,
  dbType: unknown
): string => {
  const kind = (dbType as { readonly kind?: string } | undefined)?.kind as string
  const portableType = renderPortableDatatypeCastType(dialect.name, kind)
  if (portableType !== undefined) {
    return renderDbTypeName(portableType)
  }
  if (dialect.name !== "mysql") {
    return renderDbTypeName(kind)
  }
  switch (kind) {
    case "text":
      return "char"
    case "uuid":
      return "char(36)"
    case "numeric":
      return "decimal"
    case "timestamp":
      return "datetime"
    case "bool":
    case "boolean":
      return "boolean"
    case "json":
      return "json"
    default:
      return renderDbTypeName(kind)
  }
}

const renderMysqlDdlString = (value: string): string =>
  `'${sqlText(value).replaceAll("'", "''")}'`

const renderMysqlDdlBytes = (value: Uint8Array): string =>
  `x'${Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("")}'`

const renderMysqlDdlLiteral = (
  value: unknown,
  state: RenderState,
  context: RenderValueContext = {}
): string => {
  if (isParameter(value)) throw new Error("Cannot use unbound statement parameters in DDL")
  const driverValue = toDriverValue(value, {
    dialect: "mysql",
    valueMappings: state.valueMappings,
    ...context
  })
  if (driverValue === null) {
    return "null"
  }
  switch (typeof driverValue) {
    case "boolean":
      return driverValue ? "true" : "false"
    case "number":
      if (!Number.isFinite(driverValue)) {
        throw new Error("Expected a finite numeric value")
      }
      return String(driverValue)
    case "bigint":
      return driverValue.toString()
    case "string":
      return renderMysqlDdlString(driverValue)
    case "object":
      if (driverValue instanceof Uint8Array) {
        return renderMysqlDdlBytes(driverValue)
      }
      break
  }
  throw new Error("Unsupported mysql DDL literal value")
}

const renderDdlExpression = (
  expression: DdlExpressionLike,
  state: RenderState,
  dialect: SqlDialect
): string => {
  if (SchemaExpression.isSchemaExpression(expression)) {
    return sqlText(SchemaExpression.render(expression))
  }
  return renderExpression(expression, state, {
    ...dialect,
    renderLiteral: renderMysqlDdlLiteral
  })
}

// MySQL treats BOOLEAN storage as TINYINT. CHECK requires a predicate,
// even for a Boolean column or CASE. A comparison preserves UNKNOWN.
const renderCheck = (value: DdlExpressionLike, state: RenderState, dialect: SqlDialect): string => {
  const sql = renderDdlExpression(value, state, dialect)
  if (SchemaExpression.isSchemaExpression(value)) return sql
  const node = expressionNode(value)
  switch (node.kind) {
    case "column": case "case": case "coalesce": case "function": case "customSql": case "cast":
      return `(${sql}) <> 0`
    case "literal": return node.value === null ? "null <> 0" : sql
    default: return sql
  }
}

const renderMysqlMutationLimit = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  if (ast.kind === "parameter") return renderExpression(expression, state, dialect)
  if (ast.kind === "literal" && typeof ast.value === "number" && Number.isSafeInteger(ast.value) && ast.value >= 0) {
    return String(ast.value)
  }
  throw new RangeError("MySQL mutation LIMIT requires a parameter or nonnegative integer")
}

const renderColumnDefinition = (
  dialect: SqlDialect,
  state: RenderState,
  columnName: string,
  column: Table.AnyTable[typeof Table.TypeId]["fields"][string],
  tableName?: string,
  casing?: Casing.Options
): string => {
  const expressionState = { ...state, casing, rowLocalColumns: true }
  if (isArray(column.metadata.dbType)) {
    throw new Error("Unsupported mysql array column options")
  }
  const clauses = [
    quoteColumn(columnName, state, dialect, tableName),
    column.metadata.ddlType === undefined
      ? renderDbType(dialect, column.metadata.dbType)
      : renderDbTypeName(column.metadata.ddlType)
  ]
  if (column.metadata.identity) {
    throw new Error("Unsupported mysql identity column options")
  } else if (column.metadata.generatedValue) {
    clauses.push(`generated always as (${renderDdlExpression(column.metadata.generatedValue, expressionState, dialect)}) stored`)
  } else if (column.metadata.defaultValue) {
    const value = column.metadata.defaultValue
    const sql = renderDdlExpression(value, expressionState, dialect)
    const expression = mysqlExpressionDefault(value, column.metadata.dbType)
    clauses.push(expression ? `default (${sql})` : `default ${sql}`)
  }
  if (!column.metadata.nullable) {
    clauses.push("not null")
  }
  return clauses.join(" ")
}

const renderCreateTableSql = (
  targetSource: QueryAst.FromClause,
  state: RenderState,
  dialect: SqlDialect,
  ifNotExists: unknown
): string => {
  const normalizedIfNotExists = normalizeStatementFlag(ifNotExists)
  const table = targetSource.source as Table.AnyTable
  const tableCasing = casingForTable(table, state)
  const fields = table[Table.TypeId].fields
  const definitions = Object.entries(fields).map(([columnName, column]) =>
    renderColumnDefinition(dialect, state, columnName, column, targetSource.tableName, tableCasing)
  )
  const options = table[Table.OptionsSymbol] as unknown
  const tableOptions = (Array.isArray(options) ? options : [options]) as readonly TableOptionSpec[]
  validateOptions(table[Table.TypeId].name, fields, tableOptions, tableCasing)
  for (const option of tableOptions) {
    if (typeof option !== "object" || option === null || !("kind" in option)) {
      continue
    }
    switch (option.kind) {
      case "primaryKey":
        if (option.deferrable || option.initiallyDeferred) {
          throw new Error("Unsupported mysql primary key constraint options")
        }
        definitions.push(`${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}primary key (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})`)
        break
      case "unique":
        if (option.nullsNotDistinct || option.deferrable || option.initiallyDeferred) {
          throw new Error("Unsupported mysql unique constraint options")
        }
        definitions.push(`${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}unique (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})`)
        break
      case "foreignKey": {
        if (option.deferrable || option.initiallyDeferred) {
          throw new Error("Unsupported mysql foreign key constraint options")
        }
        const reference = typeof option.references === "function"
          ? option.references()
          : option.references
        definitions.push(
          `${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}foreign key (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")}) references ${renderReferenceTable(reference, state, dialect)} (${reference.columns.map((column) => quoteReferenceColumn(column, reference, state, dialect)).join(", ")})${option.onDelete !== undefined ? ` on delete ${renderReferentialAction(option.onDelete)}` : ""}${option.onUpdate !== undefined ? ` on update ${renderReferentialAction(option.onUpdate)}` : ""}`
        )
        break
      }
      case "check":
        if (option.noInherit) {
          throw new Error("Unsupported mysql check constraint options")
        }
        definitions.push(
          `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} check (${renderCheck(option.predicate, { ...state, casing: tableCasing, rowLocalColumns: true }, dialect)})`
        )
        break
      case "index":
        break
      default:
        throw new Error("Unsupported table option kind")
    }
  }
  return `create table${normalizedIfNotExists ? " if not exists" : ""} ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)} (${definitions.join(", ")})`
}

const renderCreateIndexSql = (
  targetSource: QueryAst.FromClause,
  ddl: Extract<QueryAst.DdlClause, { readonly kind: "createIndex" }>,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const unique = normalizeStatementFlag(ddl.unique)
  const ifNotExists = normalizeStatementFlag(ddl.ifNotExists)
  const name = normalizeStatementIdentifier("createIndex", "option 'name'", ddl.name)
  if (ifNotExists) {
    throw new Error("Unsupported mysql create index options")
  }
  const table = targetSource.source as Table.AnyTable
  const tableCasing = casingForTable(table, state)
  return `create${unique ? " unique" : ""} index ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "indexes", name))} on ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)} (${ddl.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})`
}

const renderDropIndexSql = (
  targetSource: QueryAst.FromClause,
  ddl: Extract<QueryAst.DdlClause, { readonly kind: "dropIndex" }>,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const ifExists = normalizeStatementFlag(ddl.ifExists)
  const name = normalizeStatementIdentifier("dropIndex", "option 'name'", ddl.name)
  if (ifExists) {
    throw new Error("Unsupported mysql drop index options")
  }
  const table = targetSource.source as Table.AnyTable
  const tableCasing = casingForTable(table, state)
  return `drop index ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "indexes", name))} on ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)}`
}

const renderMySqlJsonPathSegment = (segment: JsonPath.AnySegment | string | number): string =>
  segment?.kind === "descend" ? "**" : renderJsonPathSegment(segment)

const renderMySqlJsonPath = (
  segments: ReadonlyArray<JsonPath.AnySegment | string | number>,
  state: RenderState,
  dialect: SqlDialect
): string => {
  let path = "$"
  for (const segment of segments) {
    path += renderMySqlJsonPathSegment(segment)
  }
  return dialect.renderLiteral(path, state)
}

const isJsonArrayIndexSegment = (segment: JsonPath.AnySegment | string | number | undefined): boolean =>
  typeof segment === "number" || (typeof segment === "object" && segment !== null && segment.kind === "index")

const isExactJsonPathSegment = (segment: JsonPath.AnySegment | string | number): boolean =>
  typeof segment === "string" ||
  typeof segment === "number" ||
  (typeof segment === "object" && segment !== null && (segment.kind === "key" || segment.kind === "index"))

const assertMySqlJsonMutationPath = (
  segments: ReadonlyArray<JsonPath.AnySegment | string | number>
): void => {
  if (!segments.every(isExactJsonPathSegment)) {
    throw new Error("MySQL JSON mutation paths require key/index segments")
  }
}

const renderMySqlJsonInsertPath = (
  segments: ReadonlyArray<JsonPath.AnySegment | string | number>,
  insertAfter: boolean,
  state: RenderState,
  dialect: SqlDialect
): string => {
  if (!insertAfter || segments.length === 0) {
    return renderMySqlJsonPath(segments, state, dialect)
  }
  const last = segments[segments.length - 1]
  const index = typeof last === "number" ? last : last.index
  // There is no last+1 path. An out-of-range position appends, keeping
  // non-array parents untouched (JSON_ARRAY_APPEND would wrap scalars).
  const after = index === -1 ? 4294967295 : Math.min(index + 1, 4294967295)
  return renderMySqlJsonPath([...segments.slice(0, -1), after], state, dialect)
}

const renderMySqlJsonLiteral = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string | undefined => {
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  if (ast.kind !== "literal" && ast.kind !== "parameter") return undefined
  const json = ast.kind === "parameter" ? { ...ast.value, jsonValue: true } : JSON.stringify(ast.value)
  return `cast(${dialect.renderLiteral(json, state)} as json)`
}

const renderJsonInputExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const jsonLiteral = renderMySqlJsonLiteral(expression, state, dialect)
  if (jsonLiteral !== undefined) {
    return jsonLiteral
  }
  return renderJsonSelectSql(
    renderExpression(expression, state, dialect),
    expressionDriverContext(expression, state, dialect)
  )
}

const renderJsonOpaquePath = (
  value: unknown,
  state: RenderState,
  dialect: SqlDialect
): string => {
  if (isJsonPathValue(value)) {
    return renderMySqlJsonPath(value.segments, state, dialect)
  }
  if (typeof value === "string") {
    if (value.trim().length === 0) {
      throw new Error("SQL/JSON path input must be a non-empty string")
    }
    return dialect.renderLiteral(value, state)
  }
  if (isExpressionValue(value)) {
    const ast = (value as Expression.Any & {
      readonly [ExpressionAst.TypeId]: ExpressionAst.Any
    })[ExpressionAst.TypeId]
    if (ast.kind === "literal" && typeof ast.value === "string" && ast.value.trim().length === 0) {
      throw new Error("SQL/JSON path input must be a non-empty string")
    }
    return renderExpression(value, state, dialect)
  }
  throw new Error("Unsupported SQL/JSON path input")
}

const renderFunctionName = (name: unknown): string => {
  return sqlText(name as string)
}

const renderExtractField = (field: Expression.Any): string => {
  const ast = (field as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId] as ExpressionAst.LiteralNode<string>
  return sqlText(ast.value)
}

const renderFunctionCall = (
  name: unknown,
  args: unknown,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const functionName = renderFunctionName(name)
  const functionArgs = args as readonly Expression.Any[]
  if (functionName === "extract") {
    const field = functionArgs[0]!
    const source = functionArgs[1]!
    return `extract(${renderExtractField(field)} from ${renderExpression(source, state, dialect)})`
  }
  const renderedArgs = functionArgs.map((arg) => renderExpression(arg, state, dialect)).join(", ")
  if (functionArgs.length === 0) {
    switch (functionName) {
      case "current_date":
      case "current_time":
      case "current_timestamp":
      case "localtime":
      case "localtimestamp":
        return functionName
      default:
        return `${functionName}()`
    }
  }
  return `${functionName}(${renderedArgs})`
}

const renderJsonExpression = (
  expression: Expression.Any,
  ast: Record<string, unknown>,
  state: RenderState,
  dialect: SqlDialect
): string | undefined => {
  const kind = typeof ast.kind === "string" ? ast.kind : undefined
  if (!kind) {
    return undefined
  }

  const base = extractJsonBase(ast)
  const segments = extractJsonPathSegments(ast)
  switch (kind) {
    case "jsonGet":
    case "jsonPath":
    case "jsonAccess":
    case "jsonTraverse":
    case "jsonGetText":
    case "jsonPathText":
    case "jsonAccessText":
    case "jsonTraverseText": {
      if (!isExpressionValue(base) || segments.length === 0) {
        return undefined
      }
      const baseSql = renderExpression(base, state, dialect)
      const textMode = kind.endsWith("Text") || ast.text === true || ast.asText === true
      const extracted = `json_extract(${baseSql}, ${renderMySqlJsonPath(segments, state, dialect)})`
      // Compare JSON values before unquoting so the string "null" survives.
      return textMode ? `json_unquote(nullif(${extracted}, cast('null' as json)))` : extracted
    }
    case "jsonHasKey":
    case "jsonKeyExists":
    case "jsonHasAnyKeys":
    case "jsonHasAllKeys": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const baseSql = renderExpression(base, state, dialect)
      const keys = extractJsonKeys(ast, segments)
      if (keys.length === 0) {
        return undefined
      }
      if (keys.some((key) => typeof key !== "string" || key.length === 0)) {
        throw new Error("json key predicates require string keys")
      }
      const keyNames = keys as readonly string[]
      const mode = kind === "jsonHasAllKeys" ? "all" : "one"
      const modeSql = dialect.renderLiteral(mode, state)
      const paths = keyNames.map((segment) => renderMySqlJsonPath([segment], state, dialect)).join(", ")
      return `json_contains_path(${baseSql}, ${modeSql}, ${paths})`
    }
    case "jsonConcat":
    case "jsonMerge": {
      const required = expression[Expression.TypeId].dialect
      if (required !== dialect.name) {
        throw new Error(`JSON merge and concat require the ${required} renderer`)
      }
      if (!isExpressionValue(ast.left) || !isExpressionValue(ast.right)) {
        return undefined
      }
      return `json_merge_preserve(${renderJsonInputExpression(ast.left, state, dialect)}, ${renderJsonInputExpression(ast.right, state, dialect)})`
    }
    case "jsonBuildObject": {
      const entries = (ast as { readonly entries: readonly { readonly key: string; readonly value: Expression.Any }[] }).entries
      const renderedEntries = entries.flatMap((entry) => [
        dialect.renderLiteral(entry.key, state),
        renderJsonInputExpression(entry.value, state, dialect)
      ])
      return `json_object(${renderedEntries.join(", ")})`
    }
    case "jsonBuildArray": {
      const values = (ast as { readonly values: readonly Expression.Any[] }).values
      const renderedValues = values.map((value) => renderJsonInputExpression(value, state, dialect)).join(", ")
      return `json_array(${renderedValues})`
    }
    case "jsonToJson":
    case "jsonToJsonb":
      if (!isExpressionValue(base)) {
        return undefined
      }
      return renderMySqlJsonLiteral(base, state, dialect) ?? `json_extract(json_array(${renderJsonInputExpression(base, state, dialect)}), '$[0]')`
    case "jsonTypeOf": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const kind = `json_type(${renderExpression(base, state, dialect)})`
      // Evaluate the operand once, including when it has bound parameters.
      // The shared API returns JSON names, the dialect API returns native labels.
      if (expression[Expression.TypeId].dbType.dialect !== "standard") return kind
      return `(case ${kind}` +
        " when 'INTEGER' then 'number' when 'DOUBLE' then 'number' when 'DECIMAL' then 'number'" +
        " when 'STRING' then 'string' when 'BOOLEAN' then 'boolean' when 'ARRAY' then 'array'" +
        " when 'OBJECT' then 'object' when 'NULL' then 'null' end)"
    }
    case "jsonLength": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const document = renderExpression(base, state, dialect)
      // Native JSON_LENGTH counts a scalar as one. Portable JSON length
      // counts only array elements and object members on all engines.
      if (ast.native === true) return `json_length(${document})`
      const inline = dialect.renderLiteral === renderMysqlDdlLiteral || expression[Expression.TypeId].kind !== "scalar"
      return renderJsonDocument(base, document, inline, doc =>
        `(case when json_type(${doc}) in ('ARRAY', 'OBJECT') then json_length(${doc}) else null end)`
      )
    }
    case "jsonKeys": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      return `json_keys(${renderExpression(base, state, dialect)})`
    }
    case "jsonStripNulls":
      if (!isExpressionValue(base)) {
        return undefined
      }
      return unsupportedJsonFeature(dialect, "jsonStripNulls")
    case "jsonDelete":
    case "jsonDeletePath":
    case "jsonRemove": {
      if (!isExpressionValue(base) || segments.length === 0) {
        return undefined
      }
      assertMySqlJsonMutationPath(segments)
      return `json_remove(${renderExpression(base, state, dialect)}, ${renderMySqlJsonPath(segments, state, dialect)})`
    }
    case "jsonSet":
    case "jsonInsert": {
      if (!isExpressionValue(base) || segments.length === 0) {
        return undefined
      }
      const nextValue = extractJsonValue(ast)
      if (!isExpressionValue(nextValue)) {
        return undefined
      }
      const createMissing = ast.createMissing === true
      const insertAfter = ast.insertAfter === true
      assertMySqlJsonMutationPath(segments)
      const renderedBase = renderExpression(base, state, dialect)
      if (kind === "jsonInsert" && isJsonArrayIndexSegment(segments[segments.length - 1])) {
        const renderedPath = renderMySqlJsonInsertPath(segments, insertAfter, state, dialect)
        const renderedValue = renderJsonInputExpression(nextValue, state, dialect)
        return `json_array_insert(${renderedBase}, ${renderedPath}, ${renderedValue})`
      }
      const functionName = kind === "jsonInsert" ? "json_insert" : createMissing ? "json_set" : "json_replace"
      const renderedPath = renderMySqlJsonPath(segments, state, dialect)
      const renderedValue = renderJsonInputExpression(nextValue, state, dialect)
      return `${functionName}(${renderedBase}, ${renderedPath}, ${renderedValue})`
    }
    case "jsonPathExists": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const path = ast.path ?? ast.query ?? ast.right
      if (path === undefined) {
        return undefined
      }
      return `json_contains_path(${renderExpression(base, state, dialect)}, ${dialect.renderLiteral("one", state)}, ${renderJsonOpaquePath(path, state, dialect)})`
    }
    case "jsonPathMatch": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const path = ast.path ?? ast.query ?? ast.right
      if (path === undefined) {
        return undefined
      }
      return unsupportedJsonFeature(dialect, "jsonPathMatch")
    }
  }

  return undefined
}

const renderMutationJoins = (
  joins: readonly QueryAst.JoinClause[],
  state: RenderState,
  dialect: SqlDialect
): string => joins.map((join) => {
  if (join.kind === "full") throw new Error("Unsupported mysql full join")
  const source = renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)
  return join.kind === "cross"
    ? `cross join ${source}`
    : `${join.kind} join ${source} on ${renderExpression(join.on!, state, dialect)}`
}).join(" ")

const renderFromSources = (
  sources: readonly QueryAst.FromClause[],
  state: RenderState,
  dialect: SqlDialect
): string => sources.map((source) =>
  renderSourceReference(source.source, source.tableName, source.baseTableName, state, dialect)
).join(", ")

const renderDeleteTargets = (
  targets: readonly QueryAst.FromClause[],
  state: RenderState,
  dialect: SqlDialect
): string => targets.map((target) => dialect.quoteIdentifier(casedTableReferenceName(target.tableName, state))).join(", ")

const renderMutationProjections = (
  ast: QueryAst.Ast<Record<string, unknown>, any, "insert" | "update" | "delete">,
  state: RenderState,
  dialect: SqlDialect
): readonly Projection[] => {
  const returning = renderSelectionList(ast, state, dialect)
  if (returning.sql.length > 0) throw new Error("Unsupported mysql returning")
  return returning.projections
}

const renderMutationClauses = (
  ast: QueryAst.Ast<Record<string, unknown>, any, "update" | "delete">,
  state: RenderState,
  dialect: SqlDialect
): string => {
  let sql = ""
  const whereParts = ast.where.map((entry: QueryAst.WhereClause) => renderExpression(entry.predicate, state, dialect))
  if (whereParts.length > 0) {
    sql += ` where ${whereParts.join(" and ")}`
  }
  if (ast.orderBy.length > 0) {
    sql += ` order by ${ast.orderBy.map((entry: QueryAst.OrderByClause) => `${renderExpression(entry.value, state, dialect)} ${entry.direction}`).join(", ")}`
  }
  if (ast.limit) {
    sql += ` limit ${renderMysqlMutationLimit(ast.limit, state, dialect)}`
  }
  return sql
}

const renderMysqlMutationLock = (
  lock: QueryAst.LockClause | undefined,
  statement: "update" | "delete"
): string => {
  if (!lock) {
    return ""
  }
  return renderMysqlMutationLockMode(lock.mode, statement)
}

const renderTransactionClause = (
  clause: QueryAst.TransactionClause,
  dialect: SqlDialect
): string => {
  switch (clause.kind) {
    case "transaction": {
      const modes: string[] = []
      const isolationLevel = renderTransactionIsolationLevel(clause.isolationLevel)
      if (isolationLevel) {
        modes.push(isolationLevel)
      }
      if (normalizeStatementFlag(clause.readOnly)) {
        modes.push("read only")
      }
      return modes.length > 0
        ? `start transaction ${modes.join(", ")}`
        : "start transaction"
    }
    case "commit":
      return "commit"
    case "rollback":
      return "rollback"
    case "savepoint":
      return `savepoint ${dialect.quoteIdentifier(normalizeStatementIdentifier("savepoint", "name", clause.name))}`
    case "rollbackTo":
      return `rollback to savepoint ${dialect.quoteIdentifier(normalizeStatementIdentifier("rollbackTo", "name", clause.name))}`
    case "releaseSavepoint":
      return `release savepoint ${dialect.quoteIdentifier(normalizeStatementIdentifier("releaseSavepoint", "name", clause.name))}`
  }
  return "start transaction"
}

export const renderQueryAst = /*#__PURE__*/ scopedQuery((ast, state, dialect) => {
  let sql = ""
  let projections: readonly Projection[] = []

  switch (ast.kind) {
    case "select": {
      const rendered = renderSelectionList(ast, state, dialect)
      projections = rendered.projections
      const selectList = rendered.sql.length > 0 ? ` ${rendered.sql}` : ""
      const clauses = [
        ast.distinctOn && ast.distinctOn.length > 0
          ? `select distinct on (${ast.distinctOn.map((value) => renderExpression(value, state, dialect)).join(", ")})${selectList}`
          : `select${ast.distinct ? " distinct" : ""}${selectList}`
      ]
      if (ast.joins.some((join) => join.kind === "full")) {
        throw new Error("Unsupported mysql full join")
      }
      clauses.push(...renderSelectClauses(ast, state, dialect, rendered.distinctOrder))
      if (ast.lock) {
        clauses.push(
          `${renderSelectLockMode(ast.lock.mode)}${ast.lock.nowait ? " nowait" : ""}${ast.lock.skipLocked ? " skip locked" : ""}`
        )
      }
      sql = clauses.join(" ")
      break
    }
    case "set":
      return renderSetQuery(ast, state, dialect)
    case "insert": {
      const insertAst = ast as QueryAst.Ast<Record<string, unknown>, any, "insert">
      const targetSource = insertAst.into!
      const target = renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)
      const conflict = expectConflictClause(insertAst.conflict)
      sql = `insert into ${target} ${renderInsertSource(insertAst, state, dialect)}`
      if (conflict) {
        const conflictValueState = { ...state, excludedTarget: targetSource.source as Table.AnyTable }
        const updateValues = (conflict.values ?? []).map((entry) =>
          `${quoteColumn(entry.columnName, state, dialect, targetSource.tableName)} = ${renderExpression(entry.value, conflictValueState, dialect)}`
        ).join(", ")
        if (conflict.action === "doNothing") {
          sql = sql.replace(/^insert/, "insert ignore")
        } else {
          sql += ` on duplicate key update ${updateValues}`
        }
      }
      projections = renderMutationProjections(insertAst, state, dialect)
      break
    }
    case "update": {
      const updateAst = ast as QueryAst.Ast<Record<string, unknown>, any, "update">
      const targetSource = updateAst.target!
      renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)
      const targets = updateAst.targets ?? [targetSource]
      const fromSources = updateAst.fromSources ?? []
      const joined = updateAst.joins.length > 0 || fromSources.length > 0
      const assignments = updateAst.set!.map((entry) => {
        // MySQL resolves SET names against all sources, including read-only joins.
        const table = entry.tableName ?? targetSource.tableName
        const prefix = (joined || entry.tableName)
          ? dialect.quoteIdentifier(casedTableReferenceName(table, state)) + "."
          : ""
        const column = quoteColumn(entry.columnName, state, dialect, table)
        return `${prefix}${column} = ${renderExpression(entry.value, state, dialect)}`
      }).join(", ")
      const modifiers = renderMysqlMutationLock(updateAst.lock, "update")
      const extraSources = renderFromSources(fromSources, state, dialect)
      const joinSources = renderMutationJoins(updateAst.joins, state, dialect)
      const targetList = [
        ...targets.map((entry) =>
          renderSourceReference(entry.source, entry.tableName, entry.baseTableName, state, dialect)
        ),
        ...(extraSources.length > 0 ? [extraSources] : [])
      ].join(", ")
      sql = `update${modifiers} ${targetList}${joinSources.length > 0 ? ` ${joinSources}` : ""} set ${assignments}`
      sql += renderMutationClauses(updateAst, state, dialect)
      projections = renderMutationProjections(updateAst, state, dialect)
      break
    }
    case "delete": {
      const deleteAst = ast as QueryAst.Ast<Record<string, unknown>, any, "delete">
      const targetSource = deleteAst.target!
      renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)
      const targets = deleteAst.targets ?? [targetSource]
      const modifiers = renderMysqlMutationLock(deleteAst.lock, "delete")
      const hasJoinedSources = deleteAst.joins.length > 0 || targets.length > 1
      const targetList = renderDeleteTargets(targets, state, dialect)
      const fromSources = renderFromSources(targets, state, dialect)
      const joinSources = renderMutationJoins(deleteAst.joins, state, dialect)
      sql = hasJoinedSources
        ? `delete${modifiers} ${targetList} from ${fromSources}${joinSources.length > 0 ? ` ${joinSources}` : ""}`
        : `delete${modifiers} from ${fromSources}`
      sql += renderMutationClauses(deleteAst, state, dialect)
      projections = renderMutationProjections(deleteAst, state, dialect)
      break
    }
    case "truncate": {
      const truncateAst = ast as QueryAst.Ast<Record<string, unknown>, any, "truncate">
      const truncate = expectTruncateClause(truncateAst.truncate)
      const targetSource = truncateAst.target!
      const restartIdentity = truncate.restartIdentity
      const cascade = truncate.cascade
      if (restartIdentity || cascade) {
        throw new Error("Unsupported mysql truncate options")
      }
      sql = `truncate table ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)}`
      break
    }
    case "merge":
      throw new Error("Unsupported merge statement for mysql")
    case "transaction":
    case "commit":
    case "rollback":
    case "savepoint":
    case "rollbackTo":
    case "releaseSavepoint": {
      sql = renderTransactionClause(ast.transaction!, dialect)
      break
    }
    case "createTable": {
      const createTableAst = ast as QueryAst.Ast<Record<string, unknown>, any, "createTable">
      const ddl = expectDdlClauseKind(createTableAst.ddl, "createTable")
      sql = renderCreateTableSql(createTableAst.target!, state, dialect, ddl.ifNotExists)
      break
    }
    case "dropTable": {
      const dropTableAst = ast as QueryAst.Ast<Record<string, unknown>, any, "dropTable">
      const ddl = expectDdlClauseKind(dropTableAst.ddl, "dropTable")
      const ifExists = normalizeStatementFlag(ddl.ifExists)
      sql = `drop table${ifExists ? " if exists" : ""} ${renderSourceReference(dropTableAst.target!.source, dropTableAst.target!.tableName, dropTableAst.target!.baseTableName, state, dialect)}`
      break
    }
    case "createIndex": {
      const createIndexAst = ast as QueryAst.Ast<Record<string, unknown>, any, "createIndex">
      sql = renderCreateIndexSql(
        createIndexAst.target!,
        expectDdlClauseKind(createIndexAst.ddl, "createIndex"),
        state,
        dialect
      )
      break
    }
    case "dropIndex": {
      const dropIndexAst = ast as QueryAst.Ast<Record<string, unknown>, any, "dropIndex">
      sql = renderDropIndexSql(
        dropIndexAst.target!,
        expectDdlClauseKind(dropIndexAst.ddl, "dropIndex"),
        state,
        dialect
      )
      break
    }
    default: {
      if (ast.transaction !== undefined) {
        sql = renderTransactionClause(ast.transaction, dialect)
      }
      break
    }
  }

  return { sql, projections }
})

export const renderSourceReference = (
  source: unknown,
  tableName: string,
  baseTableName: string,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const renderSelectRows = (
    rows: readonly Record<string, Expression.Any>[],
    columnNames: readonly string[]
  ): string => {
    const renderedRows = rows.map((row) =>
      `select ${columnNames.map((columnName) =>
        `${renderProjectedExpression(row[columnName]!, state, dialect)} as ${dialect.quoteIdentifier(columnName)}`
      ).join(", ")}`
    )
    return `(${renderedRows.join(" union all ")}) as ${dialect.quoteIdentifier(tableName)}(${columnNames.map((columnName) => dialect.quoteIdentifier(columnName)).join(", ")})`
  }

  const renderUnnestRows = (
    arrays: Readonly<Record<string, readonly Expression.Any[]>>,
    columnNames: readonly string[]
  ): string => {
    const rowCount = arrays[columnNames[0]!]!.length
    const rows = Array.from({ length: rowCount }, (_, index) =>
      Object.fromEntries(columnNames.map((columnName) => [columnName, arrays[columnName]![index]!] as const)) as Record<string, Expression.Any>
    )
    return renderSelectRows(rows, columnNames)
  }

  if (typeof source === "object" && source !== null && "kind" in source && (source as { readonly kind?: string }).kind === "cte") {
    return dialect.quoteIdentifier(tableName)
  }
  if (typeof source === "object" && source !== null && "kind" in source && (source as { readonly kind?: string }).kind === "derived") {
    const derived = source as unknown as {
      readonly name: string
      readonly plan: Query.Plan.Any
    }
    return `(${renderNestedQuery(derived.plan, state, dialect).sql}) as ${dialect.quoteIdentifier(derived.name)}`
  }
  if (typeof source === "object" && source !== null && "kind" in source && (source as { readonly kind?: string }).kind === "lateral") {
    const lateral = source as unknown as {
      readonly name: string
      readonly plan: Query.Plan.Any
    }
    return `lateral (${renderNestedQuery(lateral.plan, state, dialect).sql}) as ${dialect.quoteIdentifier(lateral.name)}`
  }
  if (typeof source === "object" && source !== null && (source as { readonly kind?: string }).kind === "values") {
    const values = source as unknown as {
      readonly columns: Record<string, Expression.Any>
      readonly rows: readonly Record<string, Expression.Any>[]
    }
    return renderSelectRows(values.rows, Object.keys(values.columns))
  }
  if (typeof source === "object" && source !== null && (source as { readonly kind?: string }).kind === "unnest") {
    const unnest = source as unknown as {
      readonly columns: Record<string, Expression.Any>
      readonly arrays: Readonly<Record<string, readonly Expression.Any[]>>
    }
    return renderUnnestRows(unnest.arrays, Object.keys(unnest.columns))
  }
  if (typeof source === "object" && source !== null && (source as { readonly kind?: string }).kind === "tableFunction") {
    throw new Error("Unsupported table function source for SQL rendering")
  }
  return renderPhysicalTable(source, tableName, baseTableName, state, dialect)
}

/**
 * Renders a scalar expression AST into MySQL text.
 */
export const renderExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const rawAst = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId] as ExpressionAst.Any | Record<string, unknown>
  const jsonSql = renderJsonExpression(expression, rawAst as Record<string, unknown>, state, dialect)
  if (jsonSql !== undefined) {
    return jsonSql
  }
  const ast = rawAst as ExpressionAst.Any
  switch (ast.kind) {
    case "cast":
      return `cast(${renderExpression(expectValueExpression("cast", ast.value), state, dialect)} as ${renderCastType(dialect, ast.target)})`
    case "function":
      return renderFunctionCall(ast.name, ast.args, state, dialect)
    case "add":
    case "subtract":
    case "multiply":
    case "divide":
    case "modulo":
      return renderBinaryExpression(ast.kind, numericOperators[ast.kind], ast.left, ast.right, state, dialect)
    case "ilike": {
      const [left, right] = expectBinaryExpressions("ilike", ast.left, ast.right)
      return `(lower(${renderExpression(left, state, dialect)}) like lower(${renderExpression(right, state, dialect)}))`
    }
    case "regexMatch":
    case "regexIMatch":
      return renderBinaryExpression(ast.kind, "regexp", ast.left, ast.right, state, dialect)
    case "regexNotMatch":
    case "regexNotIMatch":
      return renderBinaryExpression(ast.kind, "not regexp", ast.left, ast.right, state, dialect)
    case "isDistinctFrom": {
      const [left, right] = expectBinaryExpressions("isDistinctFrom", ast.left, ast.right)
      return `(not (${renderExpression(left, state, dialect)} <=> ${renderExpression(right, state, dialect)}))`
    }
    case "isNotDistinctFrom": {
      const [left, right] = expectBinaryExpressions("isNotDistinctFrom", ast.left, ast.right)
      return `(${renderExpression(left, state, dialect)} <=> ${renderExpression(right, state, dialect)})`
    }
    case "contains":
    case "containedBy":
    case "overlaps": {
      const [left, right] = expectBinaryExpressions(ast.kind, ast.left, ast.right)
      if (!isJsonExpression(left) || !isJsonExpression(right)) {
        throw new Error("Unsupported container operator for SQL rendering")
      }
      const first = ast.kind === "containedBy" ? right : left
      const second = ast.kind === "containedBy" ? left : right
      const fn = ast.kind === "overlaps" ? "json_overlaps" : "json_contains"
      return `${fn}(${renderJsonInputExpression(first, state, dialect)}, ${renderJsonInputExpression(second, state, dialect)})`
    }
    case "sum":
    case "avg":
      return renderAggregate(ast.kind, [renderExpression(ast.value, state, dialect)], ast.modifiers, state, dialect)
    case "abs":
      return `abs(${renderExpression(expectValueExpression("abs", ast.value), state, dialect)})`
    case "round":
      return `round(${renderExpression(expectValueExpression("round", ast.value), state, dialect)})`
    case "negate":
      return `(-${renderExpression(expectValueExpression("negate", ast.value), state, dialect)})`
    case "comparisonAny":
    case "comparisonAll": {
      const quantifier = ast.kind === "comparisonAny" ? "any" : "all"
      return `(${renderExpression(ast.left, state, dialect)} ${comparisonOperators[ast.operator]} ${quantifier} (${renderSubqueryExpressionPlan(ast.plan, state, dialect)}))`
    }
    case "window":
      return renderWindow(ast, state, dialect, (value, role) => {
        if (role !== "offset") return renderExpression(value, state, dialect)
        const offset = expressionNode(value)
        if (offset.kind !== "literal" || typeof offset.value !== "number" ||
          !Number.isSafeInteger(offset.value) || offset.value < 0) {
          throw new Error(`${ast.function} offset must be a non-negative integer literal in MySQL`)
        }
        return String(offset.value)
      })
  }
  return renderCommonExpression(expression, state, dialect)
}
