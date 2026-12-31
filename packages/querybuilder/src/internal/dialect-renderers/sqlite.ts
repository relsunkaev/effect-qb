import { sqliteExtractFormats } from "../query/extract.js"
import { expressionNode } from "../query/visitor.js"
import { requiredJsonParent } from "../runtime/schema.js"
import { renderJsonDocument, unsupportedJsonFeature, extractJsonBase, isJsonPathValue, extractJsonPathSegments, extractJsonKeys, extractJsonValue, renderJsonPathSegment } from "../json/renderer.js"
import { renderSelectClauses, renderSelectionList, renderSetQuery, renderInsertSource } from "./common-query.js"
import { renderNestedQuery, scopedQuery, withConflictAlias } from "./query-scope.js"
import { expressionDriverContext, renderAggregate, renderWindow, numericOperators, renderCommonExpression, expectValueExpression, expectBinaryExpressions, renderBinaryExpression } from "./common-expression.js"
import { renderPhysicalTable, casingForTable, casedTableReferenceName, quoteColumn, stateWithTableCasing, renderReferenceTable, quoteReferenceColumn } from "./source-context.js"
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
import { expectConflictClause } from "../query/mutations.js"
import { expectDdlClauseKind, normalizeStatementFlag, normalizeStatementIdentifier } from "../query/statements.js"
import {
  isJsonDbType,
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

const renderCastType = (
  dialect: SqlDialect,
  dbType: unknown
): string => {
  const kind = (dbType as { readonly kind?: string } | undefined)?.kind as string
  const portableType = renderPortableDatatypeCastType(dialect.name, kind)
  if (portableType !== undefined) {
    return renderDbTypeName(portableType)
  }
  switch (kind) {
    case "text":
      return "text"
    case "uuid":
      return "text"
    case "numeric":
      return "numeric"
    case "int":
      return "integer"
    case "time":
      return "time"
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

const renderSqliteDdlString = (value: string): string =>
  `'${sqlText(value).replaceAll("'", "''")}'`

const renderSqliteDdlBytes = (value: Uint8Array): string =>
  `x'${Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("")}'`

const renderSqliteDdlLiteral = (
  value: unknown,
  state: RenderState,
  context: RenderValueContext = {}
): string => {
  if (isParameter(value)) throw new Error("Cannot use unbound statement parameters in DDL")
  const driverValue = toDriverValue(value, {
    dialect: "sqlite",
    valueMappings: state.valueMappings,
    ...context
  })
  if (driverValue === null) {
    return "null"
  }
  switch (typeof driverValue) {
    case "boolean":
      return driverValue ? "1" : "0"
    case "number":
      if (!Number.isFinite(driverValue)) {
        throw new Error("Expected a finite numeric value")
      }
      return String(driverValue)
    case "bigint":
      return driverValue.toString()
    case "string":
      return renderSqliteDdlString(driverValue)
    case "object":
      if (driverValue instanceof Uint8Array) {
        return renderSqliteDdlBytes(driverValue)
      }
      break
  }
  throw new Error("Unsupported sqlite DDL literal value")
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
    renderLiteral: renderSqliteDdlLiteral
  })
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
    throw new Error("Unsupported sqlite array column options")
  }
  const clauses = [
    quoteColumn(columnName, state, dialect, tableName),
    column.metadata.ddlType === undefined
      ? renderDbType(dialect, column.metadata.dbType)
      : renderDbTypeName(column.metadata.dbType.dialect === "standard" && column.metadata.dbType.kind === "timestamp"
        ? column.metadata.ddlType.replace(/^timestamp\(/, "datetime(")
        : column.metadata.ddlType)
  ]
  if (column.metadata.identity) {
    throw new Error("Unsupported sqlite identity column options")
  } else if (column.metadata.generatedValue) {
    clauses.push(`generated always as (${renderDdlExpression(column.metadata.generatedValue, expressionState, dialect)}) stored`)
  } else if (column.metadata.defaultValue) {
    const value = column.metadata.defaultValue
    const sql = renderDdlExpression(value, expressionState, dialect)
    const expression = !SchemaExpression.isSchemaExpression(value) && expressionNode(value).kind !== "literal"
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
          throw new Error("Unsupported sqlite primary key constraint options")
        }
        definitions.push(`${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}primary key (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})`)
        break
      case "unique":
        if (option.nullsNotDistinct || option.deferrable || option.initiallyDeferred) {
          throw new Error("Unsupported sqlite unique constraint options")
        }
        definitions.push(`${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}unique (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})`)
        break
      case "foreignKey": {
        const reference = typeof option.references === "function"
          ? option.references()
          : option.references
        definitions.push(
          `${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}foreign key (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")}) references ${renderReferenceTable(reference, state, dialect)} (${reference.columns.map((column) => quoteReferenceColumn(column, reference, state, dialect)).join(", ")})${option.onDelete !== undefined ? ` on delete ${renderReferentialAction(option.onDelete)}` : ""}${option.onUpdate !== undefined ? ` on update ${renderReferentialAction(option.onUpdate)}` : ""}${option.deferrable ? ` deferrable${option.initiallyDeferred ? " initially deferred" : ""}` : ""}`
        )
        break
      }
      case "check":
        if (option.noInherit) {
          throw new Error("Unsupported sqlite check constraint options")
        }
        definitions.push(
          `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} check (${renderDdlExpression(option.predicate, { ...state, casing: tableCasing, rowLocalColumns: true }, dialect)})`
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
  const maybeIfNotExists = ifNotExists ? " if not exists" : ""
  const table = targetSource.source as Table.AnyTable
  const tableCasing = casingForTable(table, state)
  return `create${unique ? " unique" : ""} index${maybeIfNotExists} ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "indexes", name))} on ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)} (${ddl.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})`
}

const renderDropIndexSql = (
  targetSource: QueryAst.FromClause,
  ddl: Extract<QueryAst.DdlClause, { readonly kind: "dropIndex" }>,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const ifExists = normalizeStatementFlag(ddl.ifExists)
  const name = normalizeStatementIdentifier("dropIndex", "option 'name'", ddl.name)
  const table = targetSource.source as Table.AnyTable
  const tableCasing = casingForTable(table, state)
  return `drop index${ifExists ? " if exists" : ""} ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "indexes", name))}`
}

const renderSqliteJsonIndex = (index: number): string =>
  index >= 0 ? String(index) : `#${index}`

const renderSqliteJsonPathSegment = (segment: JsonPath.AnySegment | string | number): string => {
  if (typeof segment === "number") {
    return `[${renderSqliteJsonIndex(segment)}]`
  }
  if (typeof segment === "object" && segment !== null && segment.kind === "index") {
    return `[${renderSqliteJsonIndex(segment.index)}]`
  }
  if (typeof segment === "object" && segment !== null && segment.kind === "slice") {
    throw new Error("SQLite JSON paths do not support slice segments")
  }
  if (typeof segment === "object" && segment !== null && segment.kind === "wildcard") {
    throw new Error("SQLite JSON paths do not support wildcard segments")
  }
  if (typeof segment === "object" && segment !== null && segment.kind === "descend") {
    throw new Error("SQLite JSON paths do not support recursive descent segments")
  }
  return renderJsonPathSegment(segment)
}

const renderSqliteJsonPath = (
  segments: ReadonlyArray<JsonPath.AnySegment | string | number>,
  state: RenderState,
  dialect: SqlDialect
): string => {
  let path = "$"
  for (const segment of segments) {
    path += renderSqliteJsonPathSegment(segment)
  }
  return dialect.renderLiteral(path, state)
}

const isJsonArrayIndexSegment = (segment: JsonPath.AnySegment | string | number | undefined): boolean =>
  typeof segment === "number" || (typeof segment === "object" && segment !== null && segment.kind === "index")

const renderJsonInputExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  if (ast.kind === "literal" || ast.kind === "parameter") {
    const json = ast.kind === "parameter" ? { ...ast.value, jsonValue: true } : JSON.stringify(ast.value)
    return `json(${dialect.renderLiteral(json, state)})`
  }
  if (isJsonDbType(expression[Expression.TypeId].dbType)) {
    return `json(${renderExpression(expression, state, dialect)})`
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
    return renderSqliteJsonPath(value.segments, state, dialect)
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
    const unit = renderExtractField(field).toLowerCase()
    if (!Object.hasOwn(sqliteExtractFormats, unit)) throw new TypeError("Invalid SQLite EXTRACT field")
    const format = sqliteExtractFormats[unit as keyof typeof sqliteExtractFormats]
    return `cast(strftime('${format}', ${renderExpression(source, state, dialect)}) as integer)`
  }
  const renderedArgs = functionArgs.map((arg) => renderExpression(arg, state, dialect)).join(", ")
  if (functionArgs.length === 0) {
    switch (functionName) {
      case "current_date":
      case "current_time":
      case "current_timestamp":
        return functionName
      case "localtime":
        return "time('now', 'localtime')"
      case "localtimestamp":
        return "datetime('now', 'localtime')"
      case "now":
        return "current_timestamp"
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
      const pathSql = renderSqliteJsonPath(segments, state, dialect)
      if (!textMode) return `(${baseSql} -> ${pathSql})`
      // json_extract exposes SQLite numbers, including 0/1 for booleans.
      const args = `${baseSql}, ${pathSql}`
      return `(case json_type(${args}) when 'true' then 'true' when 'false' then 'false' else cast(json_extract(${args}) as text) end)`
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
      const checks = keyNames.map((segment) => `json_type(${baseSql}, ${renderSqliteJsonPath([segment], state, dialect)}) is not null`)
      return `(case when ${baseSql} is null then null else ${checks.join(kind === "jsonHasAllKeys" ? " and " : " or ")} end)`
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
      return `json_patch(${renderJsonInputExpression(ast.left, state, dialect)}, ${renderJsonInputExpression(ast.right, state, dialect)})`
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
      return `json_quote(${renderJsonInputExpression(base, state, dialect)})`
    case "jsonTypeOf": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const kind = `json_type(${renderExpression(base, state, dialect)})`
      // Evaluate the operand once, including when it has bound parameters.
      // The shared API returns JSON names, the dialect API returns native labels.
      if (expression[Expression.TypeId].dbType.dialect !== "standard") return kind
      return `(case ${kind}` +
        " when 'integer' then 'number' when 'real' then 'number' when 'text' then 'string'" +
        " when 'true' then 'boolean' when 'false' then 'boolean' when 'array' then 'array'" +
        " when 'object' then 'object' when 'null' then 'null' end)"
    }
    case "jsonLength": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      if (segments.length > 0) {
        return `json_array_length(${renderExpression(base, state, dialect)}, ${renderSqliteJsonPath(segments, state, dialect)})`
      }
      const renderBase = () => renderExpression(base, state, dialect)
      return `(case when json_type(${renderBase()}) = 'array' then json_array_length(${renderBase()}) when json_type(${renderBase()}) = 'object' then (select count(*) from json_each(${renderBase()})) else null end)`
    }
    case "jsonKeys": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const renderBase = () => renderExpression(base, state, dialect)
      return `(case when json_type(${renderBase()}) = 'object' then (select json_group_array(key) from json_each(${renderBase()})) else null end)`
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
      return `json_remove(${renderExpression(base, state, dialect)}, ${renderSqliteJsonPath(segments, state, dialect)})`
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
      if (kind === "jsonInsert" && isJsonArrayIndexSegment(segments[segments.length - 1])) {
        unsupportedJsonFeature(dialect, insertAfter ? "jsonInsertAfter" : "jsonInsertArrayIndex")
      }
      const functionName = kind === "jsonInsert" ? "json_insert" : createMissing ? "json_set" : "json_replace"
      const document = renderExpression(base, state, dialect)
      const path = renderSqliteJsonPath(segments, state, dialect)
      const value = renderJsonInputExpression(nextValue, state, dialect)
      const edit = (doc: string) => `${functionName}(${doc}, ${path}, ${value})`
      if (segments.length === 1 || functionName === "json_replace") return edit(document)
      const required = requiredJsonParent(base, segments)
      if (!required) return edit(document)
      const parent = renderSqliteJsonPath(segments.slice(0, required), state, dialect)
      const guarded = (doc: string) =>
        `(case when json_type(${doc}, ${parent}) is null then ${doc} else ${edit(doc)} end)`
      const inline = dialect.renderLiteral === renderSqliteDdlLiteral || expression[Expression.TypeId].kind !== "scalar"
      return renderJsonDocument(base, document, inline, guarded)
    }
    case "jsonPathExists": {
      if (!isExpressionValue(base)) {
        return undefined
      }
      const path = ast.path ?? ast.query ?? ast.right
      if (path === undefined) {
        return undefined
      }
      const document = renderExpression(base, state, dialect)
      const target = renderJsonOpaquePath(path, state, dialect)
      const missingPath = isExpressionValue(path) ? ` or ${target} is null` : ""
      return `(case when ${document} is null${missingPath} then null else json_type(${document}, ${target}) is not null end)`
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

const renderMutationAssignment = (
  entry: QueryAst.AssignmentClause,
  state: RenderState,
  dialect: SqlDialect,
  targetTableName?: string
): string => {
  const column = entry.tableName
    ? `${dialect.quoteIdentifier(casedTableReferenceName(entry.tableName, state))}.${quoteColumn(entry.columnName, state, dialect, entry.tableName)}`
    : quoteColumn(entry.columnName, state, dialect, targetTableName)
  return `${column} = ${renderExpression(entry.value, state, dialect)}`
}

const renderJoinSourcesForMutation = (
  joins: readonly QueryAst.JoinClause[],
  state: RenderState,
  dialect: SqlDialect
): string => joins.map((join) =>
  renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)
).join(", ")

const renderFromSources = (
  sources: readonly QueryAst.FromClause[],
  state: RenderState,
  dialect: SqlDialect
): string => sources.map((source) =>
  renderSourceReference(source.source, source.tableName, source.baseTableName, state, dialect)
).join(", ")

const renderJoinPredicatesForMutation = (
  joins: readonly QueryAst.JoinClause[],
  state: RenderState,
  dialect: SqlDialect
): readonly string[] =>
  joins.flatMap((join) =>
    join.kind === "cross" || !join.on
      ? []
      : [renderExpression(join.on, state, dialect)]
  )

const renderTransactionClause = (
  clause: QueryAst.TransactionClause,
  dialect: SqlDialect
): string => {
  switch (clause.kind) {
    case "transaction": {
      if (clause.readOnly !== undefined) {
        normalizeStatementFlag(clause.readOnly)
      }
      if (clause.isolationLevel !== undefined || clause.readOnly !== undefined) {
        throw new Error("Unsupported sqlite transaction options")
      }
      return "begin"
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
  return "begin"
}

export const renderQueryAst = /*#__PURE__*/ scopedQuery((ast, state, dialect) => {
  let sql = ""
  let projections: readonly Projection[] = []

  switch (ast.kind) {
    case "select": {
      const rendered = renderSelectionList(ast, state, dialect)
      projections = rendered.projections
      const clauses = [
        ast.distinctOn && ast.distinctOn.length > 0
          ? `select distinct on (${ast.distinctOn.map((value) => renderExpression(value, state, dialect)).join(", ")}) ${rendered.sql}`
          : `select${ast.distinct ? " distinct" : ""} ${rendered.sql}`
      ]
      clauses.push(...renderSelectClauses(ast, state, dialect))
      if (ast.lock) {
        throw new Error("Unsupported sqlite row locking")
      }
      sql = clauses.join(" ")
      break
    }
    case "set":
      return renderSetQuery(ast, state, dialect)
    case "insert": {
      const insertAst = ast as QueryAst.Ast<Record<string, unknown>, any, "insert">
      const targetSource = insertAst.into!
      const conflict = expectConflictClause(insertAst.conflict)
      const returningState = state
      if (conflict) state = withConflictAlias(state, targetSource.tableName, dialect)
      const target = renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)
      sql = `insert into ${target} ${renderInsertSource(insertAst, state, dialect)}`
      if (conflict) {
        const targetCasingState = stateWithTableCasing(state, targetSource.source)
        const conflictValueState = { ...state, excludedTarget: targetSource.source as Table.AnyTable }
        const updateValues = (conflict.values ?? []).map((entry) =>
          `${quoteColumn(entry.columnName, state, dialect, targetSource.tableName)} = ${renderExpression(entry.value, conflictValueState, dialect)}`
        ).join(", ")
        const predicate = conflict.target?.kind === "columns" && conflict.target.where
          ? " where " + (conflict.target.indexPredicate
              ? renderDdlExpression(conflict.target.where, { ...targetCasingState, rowLocalColumns: true }, dialect)
              : renderExpression(conflict.target.where, state, dialect))
          : ""
        const targetSql = conflict.target?.kind === "constraint"
          ? ` on conflict on constraint ${dialect.quoteIdentifier(Casing.applyCategory(targetCasingState.casing, "constraints", conflict.target.name))}`
          : conflict.target?.kind === "columns"
            ? ` on conflict (${conflict.target.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})${predicate}`
            : " on conflict"
        sql += targetSql
        sql += conflict.action === "doNothing"
          ? " do nothing"
          : ` do update set ${updateValues}${conflict.where ? ` where ${renderExpression(conflict.where, conflictValueState, dialect)}` : ""}`
      }
      // SQLite resolves RETURNING against the original table name, even with AS.
      const returning = renderSelectionList(insertAst, returningState, dialect)
      projections = returning.projections
      if (returning.sql.length > 0) {
        sql += ` returning ${returning.sql}`
      }
      break
    }
    case "update": {
      const updateAst = ast as QueryAst.Ast<Record<string, unknown>, any, "update">
      const targetSource = updateAst.target!
      const target = renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)
      const targets = updateAst.targets ?? [targetSource]
      const fromSources = updateAst.fromSources ?? []
      if (targets.length > 1) {
        throw new Error("Unsupported sqlite multi-table update")
      }
      const assignments = updateAst.set!.map((entry) =>
        renderMutationAssignment(entry, state, dialect, targetSource.tableName)).join(", ")
      sql = `update ${target} set ${assignments}`
      const mutationSources = [
        ...(fromSources.length > 0 ? [renderFromSources(fromSources, state, dialect)] : []),
        ...(updateAst.joins.length > 0 ? [renderJoinSourcesForMutation(updateAst.joins, state, dialect)] : [])
      ].filter((part) => part.length > 0)
      if (mutationSources.length > 0) {
        sql += ` from ${mutationSources.join(", ")}`
      }
      const whereParts = [
        ...renderJoinPredicatesForMutation(updateAst.joins, state, dialect),
        ...updateAst.where.map((entry: QueryAst.WhereClause) => renderExpression(entry.predicate, state, dialect))
      ]
      if (whereParts.length > 0) {
        sql += ` where ${whereParts.join(" and ")}`
      }
      const returning = renderSelectionList(updateAst, state, dialect)
      projections = returning.projections
      if (returning.sql.length > 0) {
        sql += ` returning ${returning.sql}`
      }
      break
    }
    case "delete": {
      const deleteAst = ast as QueryAst.Ast<Record<string, unknown>, any, "delete">
      const targetSource = deleteAst.target!
      const target = renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)
      const targets = deleteAst.targets ?? [targetSource]
      if (targets.length > 1) {
        throw new Error("Unsupported sqlite multi-table delete")
      }
      if (deleteAst.joins.length > 0) {
        throw new Error("Unsupported sqlite joined delete")
      }
      sql = `delete from ${target}`
      const whereParts = deleteAst.where.map((entry: QueryAst.WhereClause) => renderExpression(entry.predicate, state, dialect))
      if (whereParts.length > 0) {
        sql += ` where ${whereParts.join(" and ")}`
      }
      const returning = renderSelectionList(deleteAst, state, dialect)
      projections = returning.projections
      if (returning.sql.length > 0) {
        sql += ` returning ${returning.sql}`
      }
      break
    }
    case "truncate":
      throw new Error("Unsupported sqlite truncate statement")
    case "merge":
      throw new Error("Unsupported merge statement for sqlite")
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
        `${renderExpression(row[columnName]!, state, dialect)} as ${dialect.quoteIdentifier(columnName)}`
      ).join(", ")}`
    )
    return `(${renderedRows.join(" union all ")}) as ${dialect.quoteIdentifier(tableName)}`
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
    throw new Error("Unsupported sqlite lateral source")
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
 * Renders a scalar expression AST into SQLite text.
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
    case "regexNotMatch":
    case "regexNotIMatch":
      expectBinaryExpressions(ast.kind, ast.left, ast.right)
      throw new Error("Unsupported sqlite regex operator")
    case "isDistinctFrom":
      return renderBinaryExpression("isDistinctFrom", "is distinct from", ast.left, ast.right, state, dialect)
    case "isNotDistinctFrom":
      return renderBinaryExpression("isNotDistinctFrom", "is not distinct from", ast.left, ast.right, state, dialect)
    case "contains":
    case "containedBy":
    case "overlaps":
      expectBinaryExpressions(ast.kind, ast.left, ast.right)
      throw new Error("Unsupported container operator for SQL rendering")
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
    case "comparisonAll":
      expectValueExpression(ast.kind, ast.left)
      throw new Error("Unsupported sqlite quantified comparison")
    case "window":
      return renderWindow(ast, state, dialect)
  }
  return renderCommonExpression(expression, state, dialect)
}
