import { isArray } from "./guards.js"
import { renderPortableDatatypeDdlType } from "./render-types.js"
import { renderDbTypeName } from "../dialect.js"
import type * as Expression from "../scalar.js"

/** Resolve portable elements recursively, retaining explicit modifiers and custom names. */
export const postgresColumnType = (dbType: Expression.DbType.Any, ddlType?: string): string => {
  if (ddlType !== undefined && ddlType !== dbType.kind) {
    let base = dbType
    while (isArray(base)) base = base.element
    return renderDbTypeName(base.dialect === "standard" && base.kind === "datetime"
      ? ddlType.replace(/^datetime\(/, "timestamp(") : ddlType)
  }
  if (isArray(dbType)) return `${postgresColumnType(dbType.element)}[]`
  return renderDbTypeName(renderPortableDatatypeDdlType("postgres", dbType.kind) ?? dbType.kind)
}

// Column-derived casts can include schema-qualified names, quoted enum or
// domain identifiers, numeric modifiers and array dimensions.
export const typeIdentifier = `(?:[a-z_][a-z0-9_$]*|"(?:[^"]|"")+")`
const parameterTypeName = /*#__PURE__*/ (() => new RegExp(
  String.raw`^(?:${typeIdentifier}(?:\.${typeIdentifier})?|double precision|(?:character|bit) varying|time(?:stamp)? (?:with|without) time zone)(?:\(\d+(?:,\s*-?\d+)?\))?(?:\[\])*$`,
  "i"
))()

// PostgreSQL gives unqualified CHAR and BIT casts an implicit length of one.
// The catalog names preserve the actual type without truncating the input.
export const postgresParameterType = (dbType: Expression.DbType.Any): string => {
  if (isArray(dbType)) return `${postgresParameterType(dbType.element)}[]`
  if (dbType.kind === "char") return "pg_catalog.bpchar"
  if (dbType.kind === "bit") return "pg_catalog.bit"
  const name = postgresColumnType(dbType)
  if (!parameterTypeName.test(name)) throw new Error("Expected a PostgreSQL parameter type name")
  return name
}
