import { unsupportedJsonFeature, extractJsonBase, isJsonPathValue, extractJsonPathSegments, extractJsonKeys, extractJsonValue, renderJsonPathSegment } from "../json/renderer.js"
import { renderProjectedExpression, renderSelectClauses, renderSelectionList, renderSetQuery, renderInsertSource, validateGrouping } from "./common-query.js"
import { renderNestedQuery, scopedQuery, withConflictAlias } from "./query-scope.js"
import { isJsonb, expressionDriverContext, renderAggregate, renderFilter, renderCommonExpression, expectValueExpression, expectBinaryExpressions, renderSubqueryExpressionPlan } from "./common-expression.js"
import { renderPhysicalTable, casingForTable, casedTableReferenceName, quoteColumn, stateWithTableCasing, renderReferenceTable, quoteReferenceColumn } from "./source-context.js"
import { isDomain, isArray, hasSubtype } from "../datatypes/guards.js"

import type * as Query from "../query/plan.js"
import * as Expression from "../scalar.js"
import * as Table from "../table.js"
import * as QueryAst from "../query/ast.js"
import { equivalentFragments } from "../sql-fragment.js"
import { isParameter } from "../parameter.js"
import { sqlText, renderDbTypeName, type RenderState, type RenderValueContext, type SqlDialect } from "../dialect.js"
import { renderPortableDatatypeCastType, renderPortableDatatypeDdlType } from "../datatypes/matrix.js"
import { postgresColumnType, postgresParameterType } from "../datatypes/postgres-type.js"
import * as ExpressionAst from "../expression-ast.js"
import { renderWindowFrame } from "../window-renderer.js"
import * as JsonPath from "../json/path.js"
import { renderSelectLockMode } from "../query/modifiers.js"
import { conflictConstraintName, expectConflictClause } from "../query/mutations.js"
import { expectDdlClauseKind, expectTruncateClause, normalizeStatementFlag, normalizeStatementIdentifier, renderTransactionIsolationLevel } from "../query/statements.js"
import {
  isJsonDbType,
  postgresMappedArrayElement,
  type PostgresArrayMapping,
  postgresArrayMapper,
  renderJsonSelectSql,
  toDriverValue
} from "../runtime/driver-value-mapping.js"
import type { Projection } from "../projections.js"
import { groupingKeyOfExpression } from "../grouping-key.js"
import { expressionChildren, expressionNode } from "../query/visitor.js"
import * as SchemaExpression from "../schema-expression-value.js"
import { renderReferentialAction, validateOptions, type DdlExpressionLike, type TableOptionSpec } from "../table-options.js"
import * as Casing from "../casing.js"

const renderCastType = (dialect: SqlDialect, dbType: Expression.DbType.Any): string =>
  dialect.name === "postgres" && dbType && isArray(dbType)
    ? postgresColumnType(dbType)
    : renderDbTypeName(renderPortableDatatypeCastType(dialect.name, dbType?.kind) ?? dbType?.kind)

const casedSchemaName = (
  table: Table.AnyTable,
  state: RenderState
): string | undefined => {
  const schemaName = table[Table.TypeId].schemaName
  return schemaName === undefined
    ? undefined
    : Casing.applyCategory(casingForTable(table, state), "schemas", schemaName)
}

const renderPostgresDdlString = (value: string, state: RenderState): string => {
  const escaped = sqlText(value).replaceAll("'", "''")
  return state.projection === "server" && escaped.includes("\\") ? `E'${escaped.replaceAll("\\", "\\\\")}'` : `'${escaped}'`
}

const renderPostgresDdlBytes = (value: Uint8Array): string =>
  `decode('${Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("")}', 'hex')`

export const renderPostgresDdlLiteral = (
  value: unknown,
  state: RenderState,
  context: RenderValueContext = {}
): string => {
  if (isParameter(value)) throw new Error("Cannot use unbound statement parameters in DDL")
  const driverValue = toDriverValue(value, {
    dialect: "postgres",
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
      return renderPostgresDdlString(driverValue, state)
    case "object":
      if (driverValue instanceof Date) return renderPostgresDdlString(driverValue.toISOString(), state)
      if (driverValue instanceof Uint8Array) {
        return renderPostgresDdlBytes(driverValue)
      }
      break
  }
  throw new Error("Unsupported postgres DDL literal value")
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
    renderLiteral: renderPostgresDdlLiteral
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
  if (dialect.name !== "postgres" && isArray(column.metadata.dbType)) {
    throw new Error(`Unsupported ${dialect.name} array column options`)
  }
  const clauses = [
    quoteColumn(columnName, state, dialect, tableName),
    dialect.name === "postgres"
      ? postgresColumnType(column.metadata.dbType, column.metadata.ddlType)
      : renderDbTypeName(column.metadata.ddlType ?? renderPortableDatatypeDdlType(dialect.name, column.metadata.dbType.kind) ?? column.metadata.dbType.kind)
  ]
  if (column.metadata.identity) {
    if (dialect.name !== "postgres") {
      throw new Error(`Unsupported ${dialect.name} identity column options`)
    }
    clauses.push(`generated ${column.metadata.identity.generation === "byDefault" ? "by default" : "always"} as identity`)
  } else if (column.metadata.generatedValue) {
    clauses.push(`generated always as (${renderDdlExpression(column.metadata.generatedValue, expressionState, dialect)}) stored`)
  } else if (column.metadata.defaultValue) {
    clauses.push(`default ${renderDdlExpression(column.metadata.defaultValue, expressionState, dialect)}`)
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
  if (dialect.name !== "postgres" && normalizedIfNotExists) {
    throw new Error(`Unsupported ${dialect.name} create table options`)
  }
  const table = targetSource.source as Table.AnyTable
  const tableCasing = casingForTable(table, state)
  const fields = table[Table.TypeId].fields
  const definitions = Object.entries(fields).map(([columnName, column]) =>
    renderColumnDefinition(dialect, state, columnName, column, targetSource.tableName, tableCasing)
  )
  const options = table[Table.OptionsSymbol] as unknown
  const tableOptions = (Array.isArray(options) ? options : [options]) as readonly TableOptionSpec[]
  validateOptions(table[Table.TypeId].name, fields, tableOptions)
  for (const option of tableOptions) {
    if (typeof option !== "object" || option === null || !("kind" in option)) {
      continue
    }
    switch (option.kind) {
      case "primaryKey":
        if (dialect.name !== "postgres" && (option.deferrable || option.initiallyDeferred)) {
          throw new Error(`Unsupported ${dialect.name} primary key constraint options`)
        }
        definitions.push(`${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}primary key (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})${option.deferrable ? ` deferrable${option.initiallyDeferred ? " initially deferred" : ""}` : ""}`)
        break
      case "unique":
        if (dialect.name !== "postgres" && (option.nullsNotDistinct || option.deferrable || option.initiallyDeferred)) {
          throw new Error(`Unsupported ${dialect.name} unique constraint options`)
        }
        definitions.push(`${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}unique${option.nullsNotDistinct ? " nulls not distinct" : ""} (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})${option.deferrable ? ` deferrable${option.initiallyDeferred ? " initially deferred" : ""}` : ""}`)
        break
      case "foreignKey": {
        if (dialect.name !== "postgres" && (option.deferrable || option.initiallyDeferred)) {
          throw new Error(`Unsupported ${dialect.name} foreign key constraint options`)
        }
        const reference = typeof option.references === "function"
          ? option.references()
          : option.references
        definitions.push(
          `${option.name ? `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} ` : ""}foreign key (${option.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")}) references ${renderReferenceTable(reference, state, dialect)} (${reference.columns.map((column) => quoteReferenceColumn(column, reference, state, dialect)).join(", ")})${option.onDelete !== undefined ? ` on delete ${renderReferentialAction(option.onDelete)}` : ""}${option.onUpdate !== undefined ? ` on update ${renderReferentialAction(option.onUpdate)}` : ""}${option.deferrable ? ` deferrable${option.initiallyDeferred ? " initially deferred" : ""}` : ""}`
        )
        break
      }
      case "check":
        if (dialect.name !== "postgres" && option.noInherit) {
          throw new Error(`Unsupported ${dialect.name} check constraint options`)
        }
        definitions.push(
          `constraint ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "constraints", option.name))} check (${renderDdlExpression(option.predicate, { ...state, casing: tableCasing, rowLocalColumns: true }, dialect)})${option.noInherit ? " no inherit" : ""}`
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
  if (dialect.name !== "postgres" && ifNotExists) {
    throw new Error(`Unsupported ${dialect.name} create index options`)
  }
  const maybeIfNotExists = dialect.name === "postgres" && ifNotExists ? " if not exists" : ""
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
  if (dialect.name !== "postgres" && ifExists) {
    throw new Error(`Unsupported ${dialect.name} drop index options`)
  }
  if (dialect.name === "postgres") {
    const table = typeof targetSource.source === "object" &&
      targetSource.source !== null &&
      Table.TypeId in targetSource.source
      ? targetSource.source as Table.AnyTable
      : undefined
    const schemaName = table?.[Table.TypeId].schemaName
    const tableCasing = table === undefined ? state.casing : casingForTable(table, state)
    const renderedSchemaName = table === undefined ? schemaName : casedSchemaName(table, state)
    const renderedIndexName = Casing.applyCategory(tableCasing, "indexes", name)
    const indexName = schemaName === undefined || schemaName === "public"
      ? dialect.quoteIdentifier(renderedIndexName)
      : `${dialect.quoteIdentifier(renderedSchemaName ?? schemaName)}.${dialect.quoteIdentifier(renderedIndexName)}`
    return `drop index${ifExists ? " if exists" : ""} ${indexName}`
  }
  const table = targetSource.source as Table.AnyTable
  const tableCasing = casingForTable(table, state)
  return `drop index ${dialect.quoteIdentifier(Casing.applyCategory(tableCasing, "indexes", name))} on ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)}`
}

const isExpression = (value: unknown): value is Expression.Any =>
  value !== null && typeof value === "object" && Expression.TypeId in value

const isJsonExpression = (value: unknown): value is Expression.Any =>
  isExpression(value) && isJsonDbType(value[Expression.TypeId].dbType)

const renderNumericExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const ast = expressionNode(expression)
  if (ast.kind === "literal" && typeof ast.value === "number" && expression[Expression.TypeId].dbType.kind === "real") {
    return renderProjectedExpression(expression, state, dialect)
  }
  const rendered = renderExpression(expression, state, dialect)
  return dialect.name === "postgres" && ast.kind === "literal"
    ? `cast(${rendered} as ${renderCastType(dialect, expression[Expression.TypeId].dbType)})`
    : rendered
}

const renderNumericBinaryExpression = (
  functionName: string,
  operator: string,
  left: unknown,
  right: unknown,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const [leftExpression, rightExpression] = expectBinaryExpressions(functionName, left, right)
  return `(${renderNumericExpression(leftExpression, state, dialect)} ${operator} ${renderNumericExpression(rightExpression, state, dialect)})`
}

const postgresRangeSubtypeByKind: Readonly<Record<string, string>> = {
  int4range: "int4",
  int8range: "int8",
  numrange: "numeric",
  tsrange: "timestamp",
  tstzrange: "timestamptz",
  daterange: "date",
  int4multirange: "int4",
  int8multirange: "int8",
  nummultirange: "numeric",
  tsmultirange: "timestamp",
  tstzmultirange: "timestamptz",
  datemultirange: "date"
}

const postgresRangeSubtypeKey = (dbType: Expression.DbType.Any): string | undefined => {
  if (isDomain(dbType)) {
    return postgresRangeSubtypeKey(dbType.base)
  }
  if (hasSubtype(dbType)) {
    return postgresRangeSubtypeKey(dbType.subtype) ?? dbType.subtype.kind
  }
  return postgresRangeSubtypeByKind[dbType.kind]
}

const assertCompatiblePostgresRangeOperands = (
  left: Expression.Any,
  right: Expression.Any
): void => {
  const leftKey = postgresRangeSubtypeKey(left[Expression.TypeId].dbType)
  const rightKey = postgresRangeSubtypeKey(right[Expression.TypeId].dbType)
  if (leftKey !== undefined && rightKey !== undefined && leftKey !== rightKey) {
    throw new Error("Incompatible postgres range operands")
  }
}

const renderJsonPathStringLiteral = (segments: ReadonlyArray<JsonPath.AnySegment | string | number>): string => {
  let path = "$"
  for (const segment of segments) {
    path += renderJsonPathSegment(segment)
  }
  return path
}

const renderMySqlJsonPath = (
  segments: ReadonlyArray<JsonPath.AnySegment | string | number>,
  state: RenderState,
  dialect: SqlDialect
): string => dialect.renderLiteral(renderJsonPathStringLiteral(segments), state)

const renderPostgresJsonPathArray = (
  segments: ReadonlyArray<JsonPath.AnySegment | string | number>,
  state: RenderState,
  dialect: SqlDialect
): string => `array[${segments.map((segment) => {
  if (typeof segment === "string") {
    return dialect.renderLiteral(segment, state)
  }
  if (typeof segment === "number") {
    return dialect.renderLiteral(String(segment), state)
  }
  switch (segment.kind) {
    case "key":
      return dialect.renderLiteral(segment.key, state)
    case "index":
      return dialect.renderLiteral(String(segment.index), state)
    default:
      throw new Error("Postgres JSON traversal requires exact key/index segments")
  }
}).join(", ")}]`

const renderPostgresTextLiteral = (
  value: string,
  state: RenderState,
  dialect: SqlDialect
): string => `cast(${dialect.renderLiteral(value, state)} as text)`

const renderPostgresJsonAccessStep = (
  segment: JsonPath.AnySegment,
  textMode: boolean,
  state: RenderState,
  dialect: SqlDialect
): string => {
  switch (segment.kind) {
    case "key":
      return `${textMode ? "->>" : "->"} ${dialect.renderLiteral(segment.key, state)}`
    case "index":
      return `${textMode ? "->>" : "->"} cast(${dialect.renderLiteral(segment.index, state)} as integer)`
    default:
      throw new Error("Postgres exact JSON access requires key/index segments")
  }
}

const renderPostgresJsonValue = (
  value: unknown,
  state: RenderState,
  dialect: SqlDialect
): string => {
  if (!isExpression(value)) {
    throw new Error("Expected a JSON expression")
  }
  const ast = (value as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  if (ast.kind === "literal" || ast.kind === "parameter") {
    // Date literals represent SQL timestamps. JSON.stringify would append
    // a UTC designator even when the expression has no time zone.
    if (ast.kind === "literal" && ast.value instanceof Date) {
      return `to_jsonb(${renderProjectedExpression(value, state, dialect)})`
    }
    // PostgreSQL expects JSON text, including quotes around string scalars.
    const json = ast.kind === "parameter" ? { ...ast.value, jsonValue: true } : JSON.stringify(ast.value)
    return `cast(${dialect.renderLiteral(json, state)} as jsonb)`
  }
  const rendered = renderExpression(value, state, dialect)
  return isJsonb(value[Expression.TypeId].dbType)
    ? rendered
    : `cast(${rendered} as jsonb)`
}

const renderJsonInputExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const ast = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId]
  if (dialect.name === "postgres" && (ast.kind === "literal" || ast.kind === "parameter")) {
    return renderPostgresJsonValue(expression, state, dialect)
  }
  return renderJsonSelectSql(
    renderExpression(expression, state, dialect, "json"),
    expressionDriverContext(expression, state, dialect)
  )
}

const renderPostgresJsonKind = (
  value: Expression.Any
): "json" | "jsonb" => isJsonb(value[Expression.TypeId].dbType) ? "jsonb" : "json"

const renderJsonOpaquePath = (
  value: unknown,
  state: RenderState,
  dialect: SqlDialect
): string => {
  if (isJsonPathValue(value)) {
    return dialect.renderLiteral(renderJsonPathStringLiteral(value.segments), state)
  }
  if (typeof value === "string") {
    if (value.trim().length === 0) {
      throw new Error("SQL/JSON path input must be a non-empty string")
    }
    return dialect.renderLiteral(value, state)
  }
  if (isExpression(value)) {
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
  if (functionName === "array") {
    return `ARRAY[${functionArgs.map((arg) => renderExpression(arg, state, dialect)).join(", ")}]`
  }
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
  const exact = segments.every((segment) => segment.kind === "key" || segment.kind === "index")
  const postgresExpressionKind = dialect.name === "postgres" && isJsonExpression(expression)
    ? renderPostgresJsonKind(expression)
    : undefined
  const postgresBaseKind = dialect.name === "postgres" && isJsonExpression(base)
    ? renderPostgresJsonKind(base)
    : undefined

  switch (kind) {
    case "jsonGet":
    case "jsonPath":
    case "jsonAccess":
    case "jsonTraverse":
    case "jsonGetText":
    case "jsonPathText":
    case "jsonAccessText":
    case "jsonTraverseText": {
      if (!isExpression(base) || segments.length === 0) {
        return undefined
      }
      const baseSql = renderExpression(base, state, dialect)
      const textMode = kind.endsWith("Text") || ast.text === true || ast.asText === true
      if (dialect.name === "postgres") {
        if (exact) {
          return segments.length === 1
            ? `(${baseSql} ${renderPostgresJsonAccessStep(segments[0]!, textMode, state, dialect)})`
            : `(${baseSql} ${textMode ? "#>>" : "#>"} ${renderPostgresJsonPathArray(segments, state, dialect)})`
        }
        const jsonPathLiteral = dialect.renderLiteral(renderJsonPathStringLiteral(segments), state)
        const queried = `jsonb_path_query_first(${renderPostgresJsonValue(base, state, dialect)}, ${jsonPathLiteral})`
        return textMode ? `(${queried} #>> '{}')` : queried
      }
      if (dialect.name === "mysql") {
        const extracted = `json_extract(${baseSql}, ${renderMySqlJsonPath(segments, state, dialect)})`
        // Compare JSON values before unquoting so the string "null" survives.
        return textMode ? `json_unquote(nullif(${extracted}, cast('null' as json)))` : extracted
      }
      return undefined
    }
    case "jsonHasKey":
    case "jsonKeyExists":
    case "jsonHasAnyKeys":
    case "jsonHasAllKeys": {
      if (!isExpression(base)) {
        return undefined
      }
      const baseSql = dialect.name === "postgres"
        ? renderPostgresJsonValue(base, state, dialect)
        : renderExpression(base, state, dialect)
      const keys = extractJsonKeys(ast, segments)
      if (keys.length === 0) {
        return undefined
      }
      if (keys.some((key) => typeof key !== "string" || key.length === 0)) {
        throw new Error("json key predicates require string keys")
      }
      const keyNames = keys as readonly string[]
      if (dialect.name === "postgres") {
        if (kind === "jsonHasAnyKeys") {
          return `(${baseSql} ?| array[${keyNames.map((key) => renderPostgresTextLiteral(key, state, dialect)).join(", ")}])`
        }
        if (kind === "jsonHasAllKeys") {
          return `(${baseSql} ?& array[${keyNames.map((key) => renderPostgresTextLiteral(key, state, dialect)).join(", ")}])`
        }
        return `(${baseSql} ? ${renderPostgresTextLiteral(keyNames[0]!, state, dialect)})`
      }
      if (dialect.name === "mysql") {
        const mode = kind === "jsonHasAllKeys" ? "all" : "one"
        const paths = keyNames.map((segment) => renderMySqlJsonPath([segment], state, dialect)).join(", ")
        return `json_contains_path(${baseSql}, ${dialect.renderLiteral(mode, state)}, ${paths})`
      }
      return undefined
    }
    case "jsonConcat":
    case "jsonMerge": {
      const required = expression[Expression.TypeId].dialect
      if (required !== dialect.name) {
        throw new Error(`JSON merge and concat require the ${required} renderer`)
      }
      if (!isExpression(ast.left) || !isExpression(ast.right)) {
        return undefined
      }
      if (dialect.name === "postgres") {
        return `(${renderPostgresJsonValue(ast.left, state, dialect)} || ${renderPostgresJsonValue(ast.right, state, dialect)})`
      }
      if (dialect.name === "mysql") {
        return `json_merge_preserve(${renderExpression(ast.left, state, dialect)}, ${renderExpression(ast.right, state, dialect)})`
      }
      return undefined
    }
    case "jsonBuildObject": {
      const entries = (ast as { readonly entries: readonly { readonly key: string; readonly value: Expression.Any }[] }).entries
      const renderedEntries = entries.flatMap((entry) => [
        `cast(${dialect.renderLiteral(entry.key, state)} as text)`,
        renderJsonInputExpression(entry.value, state, dialect)
      ])
      if (dialect.name === "postgres") {
        return `${postgresExpressionKind === "jsonb" ? "jsonb" : "json"}_build_object(${renderedEntries.join(", ")})`
      }
      if (dialect.name === "mysql") {
        return `json_object(${renderedEntries.join(", ")})`
      }
      return undefined
    }
    case "jsonBuildArray": {
      const values = (ast as { readonly values: readonly Expression.Any[] }).values
      const renderedValues = values.map((value) => renderJsonInputExpression(value, state, dialect)).join(", ")
      if (dialect.name === "postgres") {
        return `${postgresExpressionKind === "jsonb" ? "jsonb" : "json"}_build_array(${renderedValues})`
      }
      if (dialect.name === "mysql") {
        return `json_array(${renderedValues})`
      }
      return undefined
    }
    case "jsonToJson":
      if (!isExpression(base)) {
        return undefined
      }
      if (dialect.name === "postgres") {
        return `to_json(${renderJsonInputExpression(base, state, dialect)})`
      }
      if (dialect.name === "mysql") {
        return `cast(${renderExpression(base, state, dialect)} as json)`
      }
      return undefined
    case "jsonToJsonb":
      if (!isExpression(base)) {
        return undefined
      }
      if (dialect.name === "postgres") {
        return `to_jsonb(${renderJsonInputExpression(base, state, dialect)})`
      }
      if (dialect.name === "mysql") {
        return `cast(${renderExpression(base, state, dialect)} as json)`
      }
      return undefined
    case "jsonTypeOf":
      if (!isExpression(base)) {
        return undefined
      }
      if (dialect.name === "postgres") {
        const baseSql = renderExpression(base, state, dialect)
        return `${postgresBaseKind === "jsonb" ? "jsonb" : "json"}_typeof(${baseSql})`
      }
      if (dialect.name === "mysql") {
        return `json_type(${renderExpression(base, state, dialect)})`
      }
      return undefined
    case "jsonLength":
      if (!isExpression(base)) {
        return undefined
      }
      if (dialect.name === "postgres") {
        const baseSql = renderExpression(base, state, dialect)
        const typeOf = `${postgresBaseKind === "jsonb" ? "jsonb" : "json"}_typeof`
        const arrayLength = `${postgresBaseKind === "jsonb" ? "jsonb" : "json"}_array_length`
        const objectKeys = `${postgresBaseKind === "jsonb" ? "jsonb" : "json"}_object_keys`
        return `(case when ${typeOf}(${baseSql}) = 'array' then ${arrayLength}(${baseSql}) when ${typeOf}(${baseSql}) = 'object' then (select count(*)::int from ${objectKeys}(${baseSql})) else null end)`
      }
      if (dialect.name === "mysql") {
        return `json_length(${renderExpression(base, state, dialect)})`
      }
      return undefined
    case "jsonKeys":
      if (!isExpression(base)) {
        return undefined
      }
      if (dialect.name === "postgres") {
        const baseSql = renderExpression(base, state, dialect)
        const typeOf = `${postgresBaseKind === "jsonb" ? "jsonb" : "json"}_typeof`
        const objectKeys = `${postgresBaseKind === "jsonb" ? "jsonb" : "json"}_object_keys`
        return `(case when ${typeOf}(${baseSql}) = 'object' then to_json(array(select ${objectKeys}(${baseSql}))) else null end)`
      }
      if (dialect.name === "mysql") {
        return `json_keys(${renderExpression(base, state, dialect)})`
      }
      return undefined
    case "jsonStripNulls":
      if (!isExpression(base)) {
        return undefined
      }
      if (dialect.name === "postgres") {
        return `${postgresBaseKind === "jsonb" ? "jsonb" : "json"}_strip_nulls(${renderExpression(base, state, dialect)})`
      }
      unsupportedJsonFeature(dialect, "jsonStripNulls")
      return undefined
    case "jsonDelete":
    case "jsonDeletePath":
    case "jsonRemove": {
      if (!isExpression(base) || segments.length === 0) {
        return undefined
      }
      if (dialect.name === "postgres") {
        const baseSql = renderPostgresJsonValue(base, state, dialect)
        if (segments.length === 1 && (segments[0]!.kind === "key" || segments[0]!.kind === "index")) {
          const segment = segments[0]!
          return `(${baseSql} - ${segment.kind === "key"
            ? dialect.renderLiteral(segment.key, state)
            : `cast(${dialect.renderLiteral(segment.index, state)} as integer)`})`
        }
        return `(${baseSql} #- ${renderPostgresJsonPathArray(segments, state, dialect)})`
      }
      if (dialect.name === "mysql") {
        return `json_remove(${renderExpression(base, state, dialect)}, ${segments.map((segment) =>
          renderMySqlJsonPath([segment], state, dialect)
        ).join(", ")})`
      }
      return undefined
    }
    case "jsonSet":
    case "jsonInsert": {
      if (!isExpression(base) || segments.length === 0) {
        return undefined
      }
      const nextValue = extractJsonValue(ast)
      if (!isExpression(nextValue)) {
        return undefined
      }
      const createMissing = ast.createMissing === true
      const insertAfter = ast.insertAfter === true
      if (dialect.name === "postgres") {
        const functionName = kind === "jsonInsert" ? "jsonb_insert" : "jsonb_set"
        const extra =
          kind === "jsonInsert"
            ? `, ${insertAfter ? "true" : "false"}`
            : `, ${createMissing ? "true" : "false"}`
        return `${functionName}(${renderPostgresJsonValue(base, state, dialect)}, ${renderPostgresJsonPathArray(segments, state, dialect)}, ${renderPostgresJsonValue(nextValue, state, dialect)}${extra})`
      }
      if (dialect.name === "mysql") {
        const functionName = kind === "jsonInsert" ? "json_insert" : "json_set"
        return `${functionName}(${renderExpression(base, state, dialect)}, ${renderMySqlJsonPath(segments, state, dialect)}, ${renderExpression(nextValue, state, dialect)})`
      }
      return undefined
    }
    case "jsonPathExists": {
      if (!isExpression(base)) {
        return undefined
      }
      const path = ast.path ?? ast.query ?? ast.right
      if (path === undefined) {
        return undefined
      }
      if (dialect.name === "postgres") {
        return `(${renderPostgresJsonValue(base, state, dialect)} @? ${renderJsonOpaquePath(path, state, dialect)})`
      }
      if (dialect.name === "mysql") {
        return `json_contains_path(${renderExpression(base, state, dialect)}, ${dialect.renderLiteral("one", state)}, ${renderJsonOpaquePath(path, state, dialect)})`
      }
      return undefined
    }
    case "jsonPathMatch": {
      if (!isExpression(base)) {
        return undefined
      }
      const path = ast.path ?? ast.query ?? ast.right
      if (path === undefined) {
        return undefined
      }
      if (dialect.name === "postgres") {
        return `(${renderPostgresJsonValue(base, state, dialect)} @@ ${renderJsonOpaquePath(path, state, dialect)})`
      }
      unsupportedJsonFeature(dialect, "jsonPathMatch")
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
  const column = entry.tableName && dialect.name === "mysql"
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

const renderDeleteTargets = (
  targets: readonly QueryAst.FromClause[],
  dialect: SqlDialect
): string => targets.map((target) => dialect.quoteIdentifier(target.tableName)).join(", ")

const renderMysqlMutationLock = (
  lock: QueryAst.LockClause | undefined,
  statement: "update" | "delete"
): string => {
  if (!lock) {
    return ""
  }
  switch (lock.mode) {
    case "lowPriority":
      return " low_priority"
    case "ignore":
      return " ignore"
    case "quick":
      return statement === "delete" ? " quick" : ""
    default:
      return ""
  }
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

const assertSupportedMutationReturning = (
  dialect: SqlDialect,
  selection: Record<string, unknown>
): void => {
  if (dialect.name === "standard" && Object.keys(selection).length > 0) {
    throw new Error("Unsupported standard returning")
  }
}

const validateDistinctOnOrdering = (
  distinctOn: readonly Expression.Any[] | undefined,
  orderBy: readonly QueryAst.OrderByClause[]
): void => {
  if (distinctOn === undefined || distinctOn.length === 0 || orderBy.length === 0) {
    return
  }
  const remainingDistinctKeys = new Set(distinctOn.map(groupingKeyOfExpression))
  for (const order of orderBy) {
    const key = groupingKeyOfExpression(order.value)
    if (remainingDistinctKeys.has(key)) {
      remainingDistinctKeys.delete(key)
      continue
    }
    if (remainingDistinctKeys.size > 0) {
      throw new Error("distinctOn(...) expressions must match the leftmost orderBy(...) expressions")
    }
    return
  }
}

export const renderQueryAst = scopedQuery((ast, state, dialect) => {
  let sql = ""
  let projections: readonly Projection[] = []

  switch (ast.kind) {
    case "select": {
      validateDistinctOnOrdering(ast.distinctOn, ast.orderBy)
      if (dialect.name === "postgres" && (ast.groupBy.length || ast.distinct || ast.distinctOn?.length)) {
        const terms = [...ast.groupBy, ...ast.distinctOn ?? []]
        if (ast.distinct) terms.push(...ast.orderBy.map((entry) => entry.value))
        state = { ...state, groupedSql: new Map(terms.map((term) => [groupingKeyOfExpression(term), undefined])) }
      }
      const rendered = renderSelectionList(ast, state, dialect)
      projections = rendered.projections
      const selectList = rendered.sql.length > 0 ? ` ${rendered.sql}` : ""
      const clauses = [
        ast.distinctOn && ast.distinctOn.length > 0
          ? `select distinct on (${ast.distinctOn.map((value) => renderExpression(value, state, dialect)).join(", ")})${selectList}`
          : `select${ast.distinct ? " distinct" : ""}${selectList}`
      ]
      if (dialect.name === "standard" && ast.joins.some((join) => join.kind === "full")) {
        throw new Error("Unsupported standard full join")
      }
      clauses.push(...renderSelectClauses(ast, state, dialect))
      if (ast.lock) {
        if (dialect.name === "standard") {
          throw new Error("Unsupported standard row locking")
        }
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
      const conflict = expectConflictClause(insertAst.conflict)
      if (conflict) state = withConflictAlias(state, targetSource.tableName, dialect)
      const target = renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)
      sql = `insert into ${target} ${renderInsertSource(insertAst, state, dialect)}`
      if (conflict) {
        if (dialect.name === "standard") {
          throw new Error("Unsupported standard insert conflict")
        }
        const targetCasingState = stateWithTableCasing(state, targetSource.source)
        const conflictValueState = { ...state, excludedTarget: targetSource.source as Table.AnyTable }
        const updateValues = (conflict.values ?? []).map((entry) =>
          `${quoteColumn(entry.columnName, state, dialect, targetSource.tableName)} = ${renderExpression(entry.value, conflictValueState, dialect)}`
        ).join(", ")
        if (dialect.name === "postgres") {
          const targetSql = conflict.target?.kind === "constraint"
            ? ` on conflict on constraint ${dialect.quoteIdentifier(conflictConstraintName(
                conflictValueState.excludedTarget, conflict.target.name,
                name => Casing.applyCategory(targetCasingState.casing, "constraints", name)
              ))}`
            : conflict.target?.kind === "columns"
              ? ` on conflict (${conflict.target.columns.map((column) => quoteColumn(column, state, dialect, targetSource.tableName)).join(", ")})${conflict.target.where ? ` where ${renderExpression(conflict.target.where, state, dialect)}` : ""}`
              : " on conflict"
          sql += targetSql
          sql += conflict.action === "doNothing"
            ? " do nothing"
            : ` do update set ${updateValues}${conflict.where ? ` where ${renderExpression(conflict.where, conflictValueState, dialect)}` : ""}`
        } else if (conflict.action === "doNothing") {
          sql = sql.replace(/^insert/, "insert ignore")
        } else {
          sql += ` on duplicate key update ${updateValues}`
        }
      }
      assertSupportedMutationReturning(dialect, insertAst.select as Record<string, unknown>)
      const returning = renderSelectionList(insertAst, state, dialect)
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
      if (dialect.name === "standard" && (targets.length > 1 || fromSources.length > 0 || updateAst.joins.length > 0)) {
        throw new Error("Unsupported standard joined mutation")
      }
      const assignments = updateAst.set!.map((entry) =>
        renderMutationAssignment(entry, state, dialect, targetSource.tableName)).join(", ")
      if (dialect.name === "mysql") {
        const modifiers = renderMysqlMutationLock(updateAst.lock, "update")
        const extraSources = renderFromSources(fromSources, state, dialect)
        const joinSources = updateAst.joins.map((join) =>
          join.kind === "cross"
            ? `cross join ${renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)}`
            : `${join.kind} join ${renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)} on ${renderExpression(join.on!, state, dialect)}`
        ).join(" ")
        const targetList = [
          ...targets.map((entry) =>
            renderSourceReference(entry.source, entry.tableName, entry.baseTableName, state, dialect)
          ),
          ...(extraSources.length > 0 ? [extraSources] : [])
        ].join(", ")
        sql = `update${modifiers} ${targetList}${joinSources.length > 0 ? ` ${joinSources}` : ""} set ${assignments}`
      } else {
        sql = `update ${target} set ${assignments}`
        const mutationSources = [
          ...(fromSources.length > 0 ? [renderFromSources(fromSources, state, dialect)] : []),
          ...(updateAst.joins.length > 0 ? [renderJoinSourcesForMutation(updateAst.joins, state, dialect)] : [])
        ].filter((part) => part.length > 0)
        if (mutationSources.length > 0) {
          sql += ` from ${mutationSources.join(", ")}`
        }
      }
      const whereParts = [
        ...(dialect.name === "postgres" ? renderJoinPredicatesForMutation(updateAst.joins, state, dialect) : []),
        ...updateAst.where.map((entry: QueryAst.WhereClause) => renderExpression(entry.predicate, state, dialect))
      ]
      if (whereParts.length > 0) {
        sql += ` where ${whereParts.join(" and ")}`
      }
      if (dialect.name === "mysql" && updateAst.orderBy.length > 0) {
        sql += ` order by ${updateAst.orderBy.map((entry: QueryAst.OrderByClause) => `${renderExpression(entry.value, state, dialect)} ${entry.direction}`).join(", ")}`
      }
      if (dialect.name === "mysql" && updateAst.limit) {
        sql += ` limit ${renderExpression(updateAst.limit, state, dialect)}`
      }
      assertSupportedMutationReturning(dialect, updateAst.select as Record<string, unknown>)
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
      if (dialect.name === "standard" && (targets.length > 1 || deleteAst.joins.length > 0)) {
        throw new Error("Unsupported standard joined mutation")
      }
      if (dialect.name === "mysql") {
        const modifiers = renderMysqlMutationLock(deleteAst.lock, "delete")
        const hasJoinedSources = deleteAst.joins.length > 0 || targets.length > 1
        const targetList = renderDeleteTargets(targets, dialect)
        const fromSources = targets.map((entry) =>
          renderSourceReference(entry.source, entry.tableName, entry.baseTableName, state, dialect)
        ).join(", ")
        const joinSources = deleteAst.joins.map((join) =>
          join.kind === "cross"
            ? `cross join ${renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)}`
            : `${join.kind} join ${renderSourceReference(join.source, join.tableName, join.baseTableName, state, dialect)} on ${renderExpression(join.on!, state, dialect)}`
        ).join(" ")
        sql = hasJoinedSources
          ? `delete${modifiers} ${targetList} from ${fromSources}${joinSources.length > 0 ? ` ${joinSources}` : ""}`
          : `delete${modifiers} from ${fromSources}`
      } else {
        sql = `delete from ${target}`
        if (deleteAst.joins.length > 0) {
          sql += ` using ${renderJoinSourcesForMutation(deleteAst.joins, state, dialect)}`
        }
      }
      const whereParts = [
        ...(dialect.name === "postgres" ? renderJoinPredicatesForMutation(deleteAst.joins, state, dialect) : []),
        ...deleteAst.where.map((entry: QueryAst.WhereClause) => renderExpression(entry.predicate, state, dialect))
      ]
      if (whereParts.length > 0) {
        sql += ` where ${whereParts.join(" and ")}`
      }
      if (dialect.name === "mysql" && deleteAst.orderBy.length > 0) {
        sql += ` order by ${deleteAst.orderBy.map((entry: QueryAst.OrderByClause) => `${renderExpression(entry.value, state, dialect)} ${entry.direction}`).join(", ")}`
      }
      if (dialect.name === "mysql" && deleteAst.limit) {
        sql += ` limit ${renderExpression(deleteAst.limit, state, dialect)}`
      }
      assertSupportedMutationReturning(dialect, deleteAst.select as Record<string, unknown>)
      const returning = renderSelectionList(deleteAst, state, dialect)
      projections = returning.projections
      if (returning.sql.length > 0) {
        sql += ` returning ${returning.sql}`
      }
      break
    }
    case "truncate": {
      const truncateAst = ast as QueryAst.Ast<Record<string, unknown>, any, "truncate">
      if (dialect.name === "standard") {
        throw new Error("Unsupported standard truncate statement")
      }
      const truncate = expectTruncateClause(truncateAst.truncate)
      const targetSource = truncateAst.target!
      const restartIdentity = truncate.restartIdentity
      const cascade = truncate.cascade
      sql = `truncate table ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)}`
      if (restartIdentity) {
        sql += " restart identity"
      }
      if (cascade) {
        sql += " cascade"
      }
      break
    }
    case "merge": {
      if (dialect.name !== "postgres") {
        throw new Error(`Unsupported merge statement for ${dialect.name}`)
      }
      const mergeAst = ast as QueryAst.Ast<Record<string, unknown>, any, "merge">
      validateGrouping(mergeAst, [])
      const targetSource = mergeAst.target!
      const usingSource = mergeAst.using!
      const merge = mergeAst.merge!
      sql = `merge into ${renderSourceReference(targetSource.source, targetSource.tableName, targetSource.baseTableName, state, dialect)} using ${renderSourceReference(usingSource.source, usingSource.tableName, usingSource.baseTableName, state, dialect)} on ${renderExpression(merge.on, state, dialect)}`
      if (merge.whenMatched) {
        const matchedKind = merge.whenMatched.kind === "delete" ? "delete" : "update"
        sql += " when matched"
        if (merge.whenMatched.predicate) {
          sql += ` and ${renderExpression(merge.whenMatched.predicate, state, dialect)}`
        }
        if (matchedKind === "delete") {
          sql += " then delete"
        } else {
          const matchedUpdate = merge.whenMatched as Extract<QueryAst.MergeMatchedClause, { readonly kind: "update" }>
          sql += ` then update set ${matchedUpdate.values.map((entry) =>
            `${quoteColumn(entry.columnName, state, dialect, targetSource.tableName)} = ${renderExpression(entry.value, state, dialect)}`
          ).join(", ")}`
        }
      }
      if (merge.whenNotMatched) {
        sql += " when not matched"
        if (merge.whenNotMatched.predicate) {
          sql += ` and ${renderExpression(merge.whenNotMatched.predicate, state, dialect)}`
        }
        sql += ` then insert (${merge.whenNotMatched.values.map((entry) => quoteColumn(entry.columnName, state, dialect, targetSource.tableName)).join(", ")}) values (${merge.whenNotMatched.values.map((entry) => renderExpression(entry.value, state, dialect)).join(", ")})`
      }
      break
    }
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
      if (dialect.name !== "postgres" && ifExists) {
        throw new Error(`Unsupported ${dialect.name} drop table options`)
      }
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
    if (dialect.name === "standard") {
      throw new Error("Unsupported standard lateral source")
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
    const tableFunction = source as unknown as {
      readonly name: string
      readonly columns: Record<string, Expression.Any>
      readonly functionName: string
      readonly args: readonly Expression.Any[]
    }
    if (dialect.name !== "postgres") {
      throw new Error("Unsupported table function source for SQL rendering")
    }
    const functionName = renderFunctionName(tableFunction.functionName)
    const columnNames = Object.keys(tableFunction.columns)
    const args = tableFunction.args.map((arg) => {
      const sql = renderExpression(arg, state, dialect)
      // Unknown parameters are ambiguous among the integer, decimal and
      // temporal overloads. Numeric also supports fractional series steps.
      return functionName === "generate_series" ? `cast(${sql} as numeric)` : sql
    })
    return `${functionName}(${args.join(", ")}) as ${dialect.quoteIdentifier(tableFunction.name)}(${columnNames.map((columnName) => dialect.quoteIdentifier(columnName)).join(", ")})`
  }
  return renderPhysicalTable(source, tableName, baseTableName, state, dialect)
}

/**
 * Renders a scalar expression AST into SQL text.
 *
 * This is parameterized by a runtime dialect so the same expression walker can
 * be reused across dialect-specific renderers while still delegating quoting
 * and literal serialization to the concrete dialect implementation.
 */
export const renderExpression = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect,
  target?: "client" | "json"
): string => {
  const db = target && expression[Expression.TypeId]?.dbType
  const map = db && arrayElement(db)
    ? postgresArrayMapper(expressionDriverContext(expression, state, dialect), target === "json")
    : undefined
  const mapped = typeof map === "string"
    ? `(${renderExpressionSql(expression, state, dialect)})::${map}`
    : renderExpressionSql(expression, state, dialect, map)
  // @effect/sql-pg decodes native arrays of rank one. JSON carries the
  // projected elements of higher-rank arrays without flattening them.
  const element = target === "client" && map && db && postgresMappedArrayElement(db)
  const sql = element && isArray(element) ? `pg_catalog.to_jsonb(${mapped})` : mapped
  // PostgreSQL compares the parameter positions as part of the grouped
  // expression. Reusing the expression must reuse its slots in this scope.
  const groups = state.groupedSql
  if (!groups?.size || !sql.includes("\0")) return sql
  const key = groupingKeyOfExpression(expression)
  if (!groups.has(key)) return sql
  const existing = groups.get(key)
  if (existing === undefined) groups.set(key, sql)
  else if (equivalentFragments(existing, sql, state.params)) return existing
  return sql
}

// DISTINCT must see native values even if two values map to identical text.
// A correlated subquery can map its ordered result without changing NULL to [].
// A constant has no outer reference, so keep its aggregate in the original scope.
const mapArrayAfterAggregation = (ast: ExpressionAst.Any): boolean => {
  if (ast.kind === "window") return false
  if (ast.kind !== "function" || ast.name !== "array_agg") return true
  if (!ast.modifiers?.distinct) return false
  let arg = expressionNode(ast.args[0]!)
  while (arg.kind === "cast" || arg.kind === "collate") arg = expressionNode(arg.value)
  return arg.kind !== "literal" && arg.kind !== "parameter"
}

// PostgreSQL assigns each aggregate to its own query level. A reference in a
// sibling expression cannot keep count(1) or array_agg(constant) correlated.
const changesScope = (value: Expression.Any): boolean => {
  const node = expressionNode(value)
  if (node.kind === "window") return true
  if (ExpressionAst.isAggregateCall(node)) return !Object.keys(value[Expression.TypeId].dependencies).length
  let unsafe = false
  expressionChildren(node, child => {
    if (child && !unsafe) unsafe = changesScope(child)
  }, () => {})
  return unsafe
}

// generate_subscripts tracks each dimension separately. unnest would silently
// flatten matrices. Keep unexpected ranks intact for the JSON decoder to reject.
const mapArray = (sql: string, map: PostgresArrayMapping): string => {
  const indexes = Array.from({ length: map.rank }, (_, i) => `[i${i + 1}]`).join("")
  let array = map.item(`q.items${indexes}`)
  for (let i = map.rank; i > 0; i--) {
    array = `array(select ${array} from generate_subscripts(q.items, ${i}) i${i} order by i${i})`
  }
  const mapped = map.text
    ? `case when array_ndims(q.items) = ${map.rank} then ${array} else q.items::text[] end`
    : `case when q.items is not null then ${array} end`
  return `(select ${mapped} from (select ${sql} as items) q)`
}

const arrayElement = (db: Expression.DbType.Any): Expression.DbType.Any | undefined =>
  isDomain(db) ? arrayElement(db.base) : isArray(db) ? db.element : undefined

// PostgreSQL cannot infer an empty array's type inside a transport subquery.
// Bind the encoded items separately so that JSON objects reach the JSON driver
// mapping and SQL nulls remain distinct from JSON strings.
const bindArray = (value: unknown, db: Expression.DbType.Any, state: RenderState, dialect: SqlDialect): string => {
  const element = arrayElement(db)
  const sql = element && Array.isArray(value)
    ? `array[${value.map(item => bindArray(item, element, state, dialect)).join(", ")}]`
    : dialect.renderLiteral(value, state, element ? {} : { dbType: db })
  return `cast(${sql} as ${postgresParameterType(db)})`
}

// Portable numeric literals have a real witness but render as float8, even
// through derived columns. An untyped array parameter lets lag/lead infer
// the actual SQL type from their first argument, including an explicit real[].
const bindWindowArray = (value: unknown, db: Expression.DbType.Any, state: RenderState, dialect: SqlDialect): string => {
  if (!isArray(db) || db.element.kind !== "real" || !Array.isArray(value)) return bindArray(value, db, state, dialect)
  const items = value.map(item => {
    const encoded = toDriverValue(item, { dialect: dialect.name, dbType: db.element, valueMappings: state.valueMappings })
    if (encoded === null) return "NULL"
    if (typeof encoded === "number") return Object.is(encoded, -0) ? "-0" : String(encoded)
    return `"${String(encoded).replace(/["\\]/g, "\\$&")}"`
  })
  return dialect.renderLiteral(`{${items.join(",")}}`, state)
}

const renderExpressionSql = (
  expression: Expression.Any,
  state: RenderState,
  dialect: SqlDialect,
  mapArrayItem?: PostgresArrayMapping
): string => {
  const rawAst = (expression as Expression.Any & {
    readonly [ExpressionAst.TypeId]: ExpressionAst.Any
  })[ExpressionAst.TypeId] as ExpressionAst.Any | Record<string, unknown>
  const jsonSql = renderJsonExpression(expression, rawAst as Record<string, unknown>, state, dialect)
  if (jsonSql !== undefined) {
    return jsonSql
  }
  const ast = rawAst as ExpressionAst.Any
  // Apply transport at the result boundary, never in a CTE, predicate, or
  // ORDER BY. Keep windows and aggregates in their original query scope.
  if (mapArrayItem && (ast.kind === "coalesce" || ast.kind === "case")) {
    // Preserve the branch predicates in the caller's SELECT. Only the
    // array-valued alternatives need element transport.
    return renderCommonExpression(expression, state, {
      ...dialect,
      renderExpression(value) {
        return arrayElement(value[Expression.TypeId].dbType)
          ? renderExpressionSql(value, state, dialect, mapArrayItem)
          : renderExpression(value, state, dialect)
      }
    })
  }
  if (mapArrayItem && ast.kind === "cast" && isArray(ast.target) &&
      ast.value[Expression.TypeId].kind !== "scalar" && isArray(ast.value[Expression.TypeId].dbType)) {
    // PostgreSQL casts arrays element by element. Carry that cast to the
    // transport boundary, after any native DISTINCT and ordering.
    let element = ast.target.element
    while (isArray(element)) element = element.element
    const type = renderCastType(dialect, element)
    return renderExpressionSql(ast.value, state, dialect, {
      ...mapArrayItem, item: sql => mapArrayItem.item(`cast(${sql} as ${type})`)
    })
  }
  if (mapArrayItem && mapArrayAfterAggregation(ast)) {
    if (changesScope(expression)) {
      throw new TypeError("Project the native array in a subquery before mapping its elements")
    }
    return mapArray(renderExpressionSql(expression, state, dialect), mapArrayItem)
  }
  const renderComparisonOperator = (operator: unknown): "=" | "<>" | "<" | "<=" | ">" | ">=" =>
    ({
      eq: "=",
      neq: "<>",
      lt: "<",
      lte: "<=",
      gt: ">",
      gte: ">="
    } as const)[operator as "eq" | "neq" | "lt" | "lte" | "gt" | "gte"]!
  const renderCollation = (collation: unknown): string => {
    return (collation as readonly string[]).map((segment) => dialect.quoteIdentifier(segment)).join(".")
  }
  switch (ast.kind) {
    case "literal":
    case "parameter": {
      const db = expression[Expression.TypeId].dbType
      if (dialect.name !== "postgres") return renderCommonExpression(expression, state, dialect)
      const element = postgresMappedArrayElement(db)
      if (ast.kind === "literal" && !element) return renderCommonExpression(expression, state, dialect)
      const sql = ast.kind === "literal"
        ? renderCommonExpression(expression, state, dialect)
        : dialect.renderLiteral(ast.value, state)
      // Cast via text[] so PostgreSQL parses commas even when the target
      // extension type uses another array delimiter (e.g. geography).
      return `cast(${sql}${element ? "::pg_catalog.text[]" : ""} as ${postgresParameterType(db)})`
    }
    case "cast":
      return `cast(${renderExpression(expectValueExpression("cast", ast.value), state, dialect)} as ${renderCastType(dialect, ast.target)})`
    case "collate":
      return `(${renderExpression(expectValueExpression("collate", ast.value), state, dialect)} collate ${renderCollation(ast.collation)})`
    case "function":
      if (ast.aggregateCall) {
        const name = renderFunctionName(ast.name)
        if (ast.withinGroup) {
          const fraction = renderNumericExpression(ast.args[0]!, state, dialect)
          const value = renderNumericExpression(ast.args[1]!, state, dialect)
          return `${name}(${fraction}) within group (order by ${value} ${ast.withinGroup})${renderFilter(ast.modifiers, state, dialect)}`
        }
        // JSON constructors and aggregates use the same stored representation.
        // PostgreSQL's polymorphic array_agg and object keys need typed literals.
        const args = ast.args.map((arg, index) => {
          if (mapArrayItem && name === "array_agg") return mapArrayItem.item(renderNumericExpression(arg, state, dialect))
          if (!name.startsWith("json") || index !== ast.args.length - 1) return renderNumericExpression(arg, state, dialect)
          const json = renderJsonInputExpression(arg, state, dialect)
          // DISTINCT requires an exact argument match. A JSON cast or a custom
          // value mapping can change the comparison semantics of a sort key.
          if (ast.modifiers?.distinct && ast.modifiers.orderBy?.some(term => term.argument === index) &&
            json !== renderExpression(arg, state, dialect)) {
            throw new TypeError("DISTINCT cannot order by a converted JSON aggregate argument")
          }
          return json
        })
        return renderAggregate(name, args, ast.modifiers, state, dialect)
      }
      return renderFunctionCall(ast.name, ast.args, state, dialect)
    case "add":
      return renderNumericBinaryExpression("add", "+", ast.left, ast.right, state, dialect)
    case "subtract":
      return renderNumericBinaryExpression("subtract", "-", ast.left, ast.right, state, dialect)
    case "multiply":
      return renderNumericBinaryExpression("multiply", "*", ast.left, ast.right, state, dialect)
    case "divide":
      return renderNumericBinaryExpression("divide", "/", ast.left, ast.right, state, dialect)
    case "modulo":
      return renderNumericBinaryExpression("modulo", "%", ast.left, ast.right, state, dialect)
    case "ilike": {
      const [left, right] = expectBinaryExpressions("ilike", ast.left, ast.right)
      return dialect.name === "postgres"
        ? `(${renderExpression(left, state, dialect)} ilike ${renderExpression(right, state, dialect)})`
        : `(lower(${renderExpression(left, state, dialect)}) like lower(${renderExpression(right, state, dialect)}))`
    }
    case "regexMatch": {
      const [left, right] = expectBinaryExpressions("regexMatch", ast.left, ast.right)
      if (dialect.name === "standard") {
        throw new Error("Unsupported standard regular-expression predicates")
      }
      return dialect.name === "postgres"
        ? `(${renderExpression(left, state, dialect)} ~ ${renderExpression(right, state, dialect)})`
        : `(${renderExpression(left, state, dialect)} regexp ${renderExpression(right, state, dialect)})`
    }
    case "regexIMatch": {
      const [left, right] = expectBinaryExpressions("regexIMatch", ast.left, ast.right)
      if (dialect.name === "standard") {
        throw new Error("Unsupported standard regular-expression predicates")
      }
      return dialect.name === "postgres"
        ? `(${renderExpression(left, state, dialect)} ~* ${renderExpression(right, state, dialect)})`
        : `(${renderExpression(left, state, dialect)} regexp ${renderExpression(right, state, dialect)})`
    }
    case "regexNotMatch": {
      const [left, right] = expectBinaryExpressions("regexNotMatch", ast.left, ast.right)
      if (dialect.name === "standard") {
        throw new Error("Unsupported standard regular-expression predicates")
      }
      return dialect.name === "postgres"
        ? `(${renderExpression(left, state, dialect)} !~ ${renderExpression(right, state, dialect)})`
        : `(${renderExpression(left, state, dialect)} not regexp ${renderExpression(right, state, dialect)})`
    }
    case "regexNotIMatch": {
      const [left, right] = expectBinaryExpressions("regexNotIMatch", ast.left, ast.right)
      if (dialect.name === "standard") {
        throw new Error("Unsupported standard regular-expression predicates")
      }
      return dialect.name === "postgres"
        ? `(${renderExpression(left, state, dialect)} !~* ${renderExpression(right, state, dialect)})`
        : `(${renderExpression(left, state, dialect)} not regexp ${renderExpression(right, state, dialect)})`
    }
    case "isDistinctFrom": {
      const [left, right] = expectBinaryExpressions("isDistinctFrom", ast.left, ast.right)
      return dialect.name === "mysql"
        ? `(not (${renderExpression(left, state, dialect)} <=> ${renderExpression(right, state, dialect)}))`
        : `(${renderExpression(left, state, dialect)} is distinct from ${renderExpression(right, state, dialect)})`
    }
    case "isNotDistinctFrom": {
      const [left, right] = expectBinaryExpressions("isNotDistinctFrom", ast.left, ast.right)
      return dialect.name === "mysql"
        ? `(${renderExpression(left, state, dialect)} <=> ${renderExpression(right, state, dialect)})`
        : `(${renderExpression(left, state, dialect)} is not distinct from ${renderExpression(right, state, dialect)})`
    }
    case "contains": {
      const [leftExpression, rightExpression] = expectBinaryExpressions("contains", ast.left, ast.right)
      if (dialect.name === "postgres") {
        assertCompatiblePostgresRangeOperands(leftExpression, rightExpression)
        const left = isJsonExpression(leftExpression)
          ? renderPostgresJsonValue(leftExpression, state, dialect)
          : renderExpression(leftExpression, state, dialect)
        const right = isJsonExpression(rightExpression)
          ? renderPostgresJsonValue(rightExpression, state, dialect)
          : renderExpression(rightExpression, state, dialect)
        return `(${left} @> ${right})`
      }
      if (dialect.name === "mysql" && isJsonExpression(leftExpression) && isJsonExpression(rightExpression)) {
        return `json_contains(${renderExpression(leftExpression, state, dialect)}, ${renderExpression(rightExpression, state, dialect)})`
      }
      throw new Error("Unsupported container operator for SQL rendering")
    }
    case "containedBy": {
      const [leftExpression, rightExpression] = expectBinaryExpressions("containedBy", ast.left, ast.right)
      if (dialect.name === "postgres") {
        assertCompatiblePostgresRangeOperands(leftExpression, rightExpression)
        const left = isJsonExpression(leftExpression)
          ? renderPostgresJsonValue(leftExpression, state, dialect)
          : renderExpression(leftExpression, state, dialect)
        const right = isJsonExpression(rightExpression)
          ? renderPostgresJsonValue(rightExpression, state, dialect)
          : renderExpression(rightExpression, state, dialect)
        return `(${left} <@ ${right})`
      }
      if (dialect.name === "mysql" && isJsonExpression(leftExpression) && isJsonExpression(rightExpression)) {
        return `json_contains(${renderExpression(rightExpression, state, dialect)}, ${renderExpression(leftExpression, state, dialect)})`
      }
      throw new Error("Unsupported container operator for SQL rendering")
    }
    case "overlaps": {
      const [leftExpression, rightExpression] = expectBinaryExpressions("overlaps", ast.left, ast.right)
      if (dialect.name === "postgres") {
        assertCompatiblePostgresRangeOperands(leftExpression, rightExpression)
        const left = isJsonExpression(leftExpression)
          ? renderPostgresJsonValue(leftExpression, state, dialect)
          : renderExpression(leftExpression, state, dialect)
        const right = isJsonExpression(rightExpression)
          ? renderPostgresJsonValue(rightExpression, state, dialect)
          : renderExpression(rightExpression, state, dialect)
        return `(${left} && ${right})`
      }
      if (dialect.name === "mysql" && isJsonExpression(leftExpression) && isJsonExpression(rightExpression)) {
        return `json_overlaps(${renderExpression(leftExpression, state, dialect)}, ${renderExpression(rightExpression, state, dialect)})`
      }
      throw new Error("Unsupported container operator for SQL rendering")
    }
    case "sum":
    case "avg":
      return renderAggregate(ast.kind, [renderNumericExpression(ast.value, state, dialect)], ast.modifiers, state, dialect)
    case "abs":
      return `abs(${renderNumericExpression(expectValueExpression("abs", ast.value), state, dialect)})`
    case "round":
      return `round(${renderNumericExpression(expectValueExpression("round", ast.value), state, dialect)})`
    case "negate":
      return `(-${renderNumericExpression(expectValueExpression("negate", ast.value), state, dialect)})`
    case "comparisonAny": {
      const left = expectValueExpression("compareAny", ast.left)
      const operator = renderComparisonOperator(ast.operator)
      if (dialect.name === "standard") {
        throw new Error("Unsupported standard quantified comparison")
      }
      return `(${renderExpression(left, state, dialect)} ${operator} any (${renderSubqueryExpressionPlan(ast.plan, state, dialect)}))`
    }
    case "comparisonAll": {
      const left = expectValueExpression("compareAll", ast.left)
      const operator = renderComparisonOperator(ast.operator)
      if (dialect.name === "standard") {
        throw new Error("Unsupported standard quantified comparison")
      }
      return `(${renderExpression(left, state, dialect)} ${operator} all (${renderSubqueryExpressionPlan(ast.plan, state, dialect)}))`
    }
    case "window": {
      const argument = (value: Expression.Any) => mapArrayItem
        ? renderExpressionSql(value, state, dialect, mapArrayItem)
        : renderExpression(value, state, dialect)
      const partitionBy = ast.partitionBy as readonly Expression.Any[]
      const orderBy = ast.orderBy as readonly {
        readonly value: Expression.Any
        readonly direction: string
      }[]
      const renderSpecification = (): string => {
        const clauses: string[] = []
        if (partitionBy.length > 0) {
          clauses.push(`partition by ${partitionBy.map((value) => renderExpression(value, state, dialect)).join(", ")}`)
        }
        if (orderBy.length > 0) {
          clauses.push(`order by ${orderBy.map((entry) =>
            `${renderExpression(entry.value, state, dialect)} ${entry.direction}`
          ).join(", ")}`)
        }
        if (ast.frame !== undefined) {
          clauses.push(renderWindowFrame(ast.frame))
        }
        return clauses.join(" ")
      }
      switch (ast.function) {
        case "rowNumber":
          return `row_number() over (${renderSpecification()})`
        case "rank":
          return `rank() over (${renderSpecification()})`
        case "denseRank":
          return `dense_rank() over (${renderSpecification()})`
        case "over":
          return `${argument(ast.value as Expression.Any)} over (${renderSpecification()})`
        case "lag":
        case "lead": {
          const args = [argument(ast.value as Expression.Any)]
          if (ast.offset !== undefined) {
            args.push(renderExpression(ast.offset, state, dialect))
          }
          if (ast.defaultValue !== undefined) {
            const node = expressionNode(ast.defaultValue)
            const db = ast.defaultValue[Expression.TypeId].dbType
            if (node.kind === "literal" && !node.encodingFailure && arrayElement(db) && !postgresMappedArrayElement(db)) {
              const context = expressionDriverContext(ast.defaultValue, state, dialect)
              const bind = mapArrayItem ? bindArray : bindWindowArray
              const sql = bind(toDriverValue(node.value, context), db, state, dialect)
              args.push(mapArrayItem ? mapArray(sql, mapArrayItem) : sql)
            } else args.push(argument(ast.defaultValue))
          }
          return `${ast.function}(${args.join(", ")}) over (${renderSpecification()})`
        }
        case "firstValue":
          return `first_value(${argument(ast.value as Expression.Any)}) over (${renderSpecification()})`
        case "lastValue":
          return `last_value(${argument(ast.value as Expression.Any)}) over (${renderSpecification()})`
      }
      break
    }
  }
  return renderCommonExpression(expression, state, dialect)
}
