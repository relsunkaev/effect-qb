import { isDomain, isArray, isComposite } from "../datatypes/guards.js"
import * as Schema from "effect/Schema"

import type * as Expression from "../scalar.js"
import { isJsonValue, normalizeDbValue } from "./normalize.js"

export type DriverValueMapping = Expression.DriverValueMapping
export type DriverValueMappings = Expression.DriverValueMappings

export interface DriverValueContext {
  readonly dialect?: string
  readonly dbType?: Expression.DbType.Any
  /** A non-nullable JSON target can represent null as a JSON value only. */
  readonly nullable?: boolean | undefined
  readonly runtimeSchema?: Schema.Top
  readonly driverValueMapping?: DriverValueMapping
  readonly valueMappings?: DriverValueMappings
}

type MappingKey =
  | "fromDriver"
  | "toDriver"
  | "selectSql"
  | "jsonSelectSql"

const runtimeTagOfDbType = (
  dbType: Expression.DbType.Any | undefined
): string | undefined => {
  if (dbType === undefined) {
    return undefined
  }
  if (isDomain(dbType)) {
    return runtimeTagOfDbType(dbType.base)
  }
  if (isArray(dbType)) {
    return "array"
  }
  if (isComposite(dbType)) {
    return "record"
  }
  if ("variant" in dbType && dbType.variant === "json") {
    return "json"
  }
  if ("variant" in dbType && (dbType.variant === "enum" || dbType.variant === "set")) {
    return "string"
  }
  return dbType.runtime
}

const familyOfDbType = (
  dbType: Expression.DbType.Any | undefined
): string | undefined => {
  if (dbType === undefined) {
    return undefined
  }
  if (isDomain(dbType)) {
    return familyOfDbType(dbType.base)
  }
  return dbType.family
}

const mappingCandidates = (
  context: DriverValueContext
): readonly (DriverValueMapping | undefined)[] => {
  const dbType = context.dbType
  const runtimeTag = runtimeTagOfDbType(dbType)
  const family = familyOfDbType(dbType)
  return [
    context.driverValueMapping,
    dbType?.driverValueMapping,
    dbType === undefined ? undefined : context.valueMappings?.[dbType.kind],
    family === undefined ? undefined : context.valueMappings?.[family],
    runtimeTag === undefined ? undefined : context.valueMappings?.[runtimeTag]
  ]
}

const findMapping = <Key extends MappingKey>(
  context: DriverValueContext,
  key: Key
): NonNullable<DriverValueMapping[Key]> | undefined => {
  for (const candidate of mappingCandidates(context)) {
    const value = candidate?.[key]
    if (value !== undefined) {
      return value as NonNullable<DriverValueMapping[Key]>
    }
  }
  return undefined
}

export const hasDriverDecoder = (context: DriverValueContext): boolean =>
  findMapping(context, "fromDriver") !== undefined

export const isJsonDbType = (dbType: Expression.DbType.Any | undefined): boolean => {
  if (dbType === undefined) {
    return false
  }
  if (isDomain(dbType)) {
    return isJsonDbType(dbType.base)
  }
  if (dbType.runtime === "json") {
    return true
  }
  if (!("variant" in dbType)) {
    return false
  }
  const variant = dbType.variant as string
  return variant === "json" || variant === "jsonb"
}

const encodeWithSchema = (
  schema: Schema.Top | undefined,
  value: unknown
): { readonly value: unknown; readonly encoded: boolean } => {
  if (schema === undefined) {
    return { value, encoded: false }
  }
  if (!(Schema.is(schema) as (value: unknown) => boolean)(value)) {
    return { value, encoded: false }
  }
  return {
    value: (Schema.encodeUnknownSync as any)(schema)(value),
    encoded: true
  }
}

const validateDate = (value: unknown): void => {
  if (value instanceof Date && Number.isNaN(value.getTime())) {
    throw new Error("Expected a valid Date value")
  }
}

const transport = (
  current: unknown,
  context: DriverValueContext,
  custom: DriverValueMapping["toDriver"],
  encoded: boolean
): unknown => {
  const dbType = context.dbType
  if (custom !== undefined && dbType !== undefined) {
    return custom(current, dbType)
  }
  if (isJsonDbType(dbType)) {
    return JSON.stringify(current)
  }
  // SQLite stores booleans as integers; node:sqlite on Node 22 cannot bind them.
  if (context.dialect === "sqlite" && typeof current === "boolean") {
    return current ? 1 : 0
  }
  return dbType === undefined || !encoded
    ? current
    : normalizeDbValue(dbType, current)
}

export const toDriverValue = (
  value: unknown,
  context: DriverValueContext
): unknown => {
  if (value === null && (context.nullable !== false || !isJsonDbType(context.dbType))) return null
  validateDate(value)
  const encoded = encodeWithSchema(context.runtimeSchema, value)
  return transport(encoded.value, context, findMapping(context, "toDriver"), encoded.encoded)
}

/** Compile a strict input codec once per parameter, shared by all of its SQL and JSON slots. */
export const compileDriverEncoder = (context: DriverValueContext & {
  readonly runtimeSchema: Schema.Top
  readonly nullable: boolean
}) => {
  const encode = Schema.encodeUnknownSync(context.runtimeSchema as Schema.Codec<unknown, unknown>)
  const custom = findMapping(context, "toDriver")
  const jsonDb = isJsonDbType(context.dbType)
  return (value: unknown, needsJson: boolean) => {
    // SQL NULL takes precedence for nullable columns. A non-nullable JSON
    // column can still accept a top-level JSON null if its schema allows it.
    if (value === null && context.nullable) return { sql: null, json: "null" }
    validateDate(value)
    const encoded = encode(value)
    if (jsonDb && !context.driverValueMapping?.toDriver && !isJsonValue(encoded)) {
      throw new TypeError("Expected a JSON value")
    }
    const sql = transport(encoded, context, custom, true)
    // SQLite binds booleans as integers, but a JSON boolean must stay boolean.
    const jsonScalar = context.dialect === "sqlite" && !custom && typeof encoded === "boolean" ? encoded : sql
    const json = needsJson && !jsonDb ? JSON.stringify(jsonScalar) : sql
    if (sql === undefined || json === undefined) throw new TypeError("Parameter has no driver representation")
    return { sql, json }
  }
}

export const fromDriverValue = (
  value: unknown,
  context: DriverValueContext
): unknown => {
  if (value === null) {
    return null
  }
  const dbType = context.dbType
  const custom = findMapping(context, "fromDriver")
  if (custom !== undefined && dbType !== undefined) {
    return custom(value, dbType)
  }
  if (isJsonDbType(dbType)) {
    if (context.dialect === "sqlite") {
      if (typeof value !== "string") {
        throw new Error("Expected serialized JSON from SQLite; configure fromDriver for custom representations")
      }
      return JSON.parse(value)
    }
    return value
  }
  // The native PostgreSQL time codec returns microseconds since midnight.
  if (context.dialect === "postgres" && runtimeTagOfDbType(dbType) === "localTime" && typeof value === "bigint") {
    return postgresTime(value)
  }
  return dbType === undefined
    ? value
    : normalizeDbValue(dbType, value)
}

const postgresTime = (microseconds: bigint): string => {
  if (microseconds < 0n || microseconds >= 86_400_000_000n) {
    throw new Error("Expected a local-time value before 24:00:00")
  }
  const seconds = microseconds / 1_000_000n
  const pad = (value: bigint, width = 2) => value.toString().padStart(width, "0")
  const base = `${pad(seconds / 3600n)}:${pad(seconds / 60n % 60n)}:${pad(seconds % 60n)}`
  const fraction = microseconds % 1_000_000n
  return fraction === 0n ? base : `${base}.${pad(fraction, 6).replace(/0+$/, "")}`
}

const textCast = (sql: string): string => `(${sql})::text`

const postgresJsonSql = (
  sql: string,
  dbType: Expression.DbType.Any
): string => {
  const runtimeTag = runtimeTagOfDbType(dbType)
  switch (runtimeTag) {
    case "bigintString":
    case "decimalString":
    case "localDate":
    case "localTime":
    case "offsetTime":
    case "localDateTime":
    case "instant":
    case "year":
      return textCast(sql)
    case "bytes":
      return `encode(${sql}, 'base64')`
    default:
      return sql
  }
}

export const renderSelectSql = (
  sql: string,
  context: DriverValueContext
): string => {
  const dbType = context.dbType
  const custom = findMapping(context, "selectSql")
  if (custom !== undefined && dbType !== undefined) {
    return custom(sql, dbType)
  }
  // SQLite column affinity can store JSON numbers as SQL numbers.
  return context.dialect === "sqlite" && isJsonDbType(dbType)
    ? `cast(${sql} as text)`
    : sql
}

export const renderJsonSelectSql = (
  sql: string,
  context: DriverValueContext
): string => {
  const dbType = context.dbType
  const custom = findMapping(context, "jsonSelectSql")
  if (custom !== undefined && dbType !== undefined) {
    return custom(sql, dbType)
  }
  if (runtimeTagOfDbType(dbType) === "boolean" && (context.dialect === "mysql" || context.dialect === "sqlite")) {
    const booleanJson = `case ${sql} when 1 then 'true' when 0 then 'false' else 'null' end`
    return context.dialect === "sqlite" ? `json(${booleanJson})` : `cast(${booleanJson} as json)`
  }
  return context.dialect === "postgres" && dbType !== undefined
    ? postgresJsonSql(sql, dbType)
    : sql
}
