import { postgresParameterType } from "../datatypes/postgres-type.js"
import { isDomain, isArray, isComposite } from "../datatypes/guards.js"
import * as Schema from "effect/Schema"

import type * as Expression from "../scalar.js"
import { isPrimitiveValue, runtimeTag } from "./value.js"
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
  readonly valueMappings?: DriverValueMappings | undefined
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
  return runtimeTag(dbType)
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

// JSON.stringify silently rewrites non-finite numbers to null and omits
// undefined properties. Validate both fixed literals and bound inputs.
export const encodeJson = (value: unknown): string => {
  if (!isJsonValue(value)) throw new TypeError("Expected a JSON value")
  return JSON.stringify(value)
}

export const findMapping = <Key extends MappingKey>(
  { driverValueMapping, dbType, valueMappings }: DriverValueContext,
  key: Key
): DriverValueMapping[Key] | undefined => {
  // Built-in JSON witnesses expose the default encoder. Only an explicit
  // column or type mapping takes priority over a renderer override.
  const typeMapping = dbType?.driverValueMapping?.[key]
  const direct = driverValueMapping?.[key] ?? (typeMapping === encodeJson ? undefined : typeMapping)
  if (direct !== undefined || !dbType || !valueMappings) return direct
  const byKind = valueMappings[dbType.kind]?.[key]
  if (byKind !== undefined) return byKind
  const family = familyOfDbType(dbType)
  const byFamily = family === undefined ? undefined : valueMappings[family]?.[key]
  if (byFamily !== undefined) return byFamily
  const runtime = runtimeTagOfDbType(dbType)
  return runtime === undefined ? undefined : valueMappings[runtime]?.[key]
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

// A codec can reuse a scratch buffer and a driver can consume its arguments.
// Copy mutable SQL values at both boundaries, leaving opaque codec objects intact.
export const copyParameter = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null) return value
  if (Array.isArray(value)) return value.map(copyParameter)
  // Buffer.slice() shares storage. The typed-array method copies and preserves Buffer.
  if (value instanceof Uint8Array) return Uint8Array.prototype.slice.call(value)
  if (value instanceof Date) return new Date(value.getTime())
  return value
}

// PostgreSQL infers an array's wire type from its elements. A custom
// scalar can be represented by a different type, e.g. text for ltree.
export const postgresMappedArrayElement = (db: Expression.DbType.Any) => {
  if (!isArray(db)) return
  let scalar = db.element
  while (isArray(scalar)) scalar = scalar.element
  if (("extension" in scalar && scalar.extension) ||
    (scalar.family === "textsearch" && scalar.driverValueMapping?.selectSql)) return db.element
}

const transport = (
  current: unknown,
  context: DriverValueContext,
  custom: DriverValueMapping["toDriver"],
  encoded: boolean
): unknown => {
  const dbType = context.dbType
  if (custom !== undefined && dbType !== undefined) {
    const result = custom(current, dbType)
    if (result === undefined) throw new TypeError("Parameter has no driver representation")
    return copyParameter(result)
  }
  const element = context.dialect === "postgres" && dbType && postgresMappedArrayElement(dbType)
  if (element && Array.isArray(current)) {
    // The array schema already encoded the elements. Apply just their driver mappings.
    const item = { dialect: "postgres", dbType: element, valueMappings: context.valueMappings }
    const items = current.map(value => toDriverValue(value, item))
    // @effect/sql-pg cannot infer nested arrays or arrays of only NULLs.
    // Bind the PostgreSQL array text as one value. Only quote scalar strings,
    // since each inner array has already been encoded with its own braces.
    if (!items.every(value => value === null || typeof value === "string")) return items
    const nested = isArray(element)
    const encoded = items.map(value => {
      if (value === null) return "NULL"
      return nested ? value : `"${value.replace(/["\\]/g, "\\$&")}"`
    })
    return `{${encoded.join(",")}}`
  }
  if (isJsonDbType(dbType)) return encodeJson(current)
  // SQLite stores booleans as integers; node:sqlite on Node 22 cannot bind them.
  if (context.dialect === "sqlite" && typeof current === "boolean") {
    return current ? 1 : 0
  }
  // Native SQLite drivers cannot bind a JS Date. Use the same temporal
  // representation for raw literals as for encoded column values.
  if (context.dialect === "sqlite" && current instanceof Date) {
    return dbType === undefined ? current.toISOString() : normalizeDbValue(dbType, current)
  }
  if (dbType === undefined || !encoded) return current
  // Ordinary scalar values already have the transport type after encoding.
  if (!("base" in dbType || "element" in dbType || "fields" in dbType || "variant" in dbType) &&
    (dbType.runtime === "string" && typeof current === "string" ||
      dbType.runtime === "number" && Number.isFinite(current) ||
      dbType.runtime === "boolean" && typeof current === "boolean")) return current
  return normalizeDbValue(dbType, current)
}

export const toDriverValue = (
  value: unknown,
  context: DriverValueContext
): unknown => {
  if (value === null && (context.nullable !== false || !isJsonDbType(context.dbType))) return null
  validateDate(value)
  if (isPrimitiveValue(context.runtimeSchema, value)) return transport(value, context, findMapping(context, "toDriver"), true)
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
    const encoded = isPrimitiveValue(context.runtimeSchema, value) ? value : encode(value)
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
  // PostgreSQL decodes each array element using the scalar's wire representation.
  if (context.dialect === "postgres" && dbType && isArray(dbType) && Array.isArray(value)) {
    const item = { dialect: "postgres", dbType: dbType.element, valueMappings: context.valueMappings }
    return value.map(entry => fromDriverValue(entry, item))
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

const postgresJsonSql = (dbType: Expression.DbType.Any): ((sql: string) => string) | undefined => {
  const runtimeTag = runtimeTagOfDbType(dbType)
  switch (runtimeTag) {
    case "bigintString":
    case "year":
      return textCast
    case "decimalString":
      return sql => textCast(`trim_scale(${sql})`)
    case "offsetTime":
      // timetz prints whole-hour offsets as +HH, even inside JSON.
      return sql => `regexp_replace(${textCast(sql)}, '[+-][0-9]{2}$', '\\&:00')`
    case "bytes":
      return sql => `encode(${sql}, 'base64')`
    default:
      // The native PostgreSQL JSON encoder emits ISO dates, times and
      // timestamps including microseconds, independent of DateStyle.
      return undefined
  }
}

export interface PostgresArrayMapping {
  readonly item: (sql: string) => string
  readonly rank: number
  readonly text: boolean
}

/** An explicit mapping for the entire array takes priority over element mappings. */
export const postgresArrayMapper = (context: DriverValueContext, json: boolean): PostgresArrayMapping | string | undefined => {
  if (!context.dbType) return
  let db: Expression.DbType.Any = context.dbType
  const key = json ? "jsonSelectSql" : "selectSql"
  while (isDomain(db)) db = db.base
  if (!isArray(db) || findMapping(context, key)) return
  let domainElement = false
  let rank = 0
  while (isArray(db)) {
    rank++
    const element: Expression.DbType.Any = db.element
    const custom = findMapping({ valueMappings: context.valueMappings, dbType: element }, key)
    if (custom) return { item: sql => custom(sql, element), rank, text: false }
    db = element
    if (isDomain(db)) domainElement = true
    while (isDomain(db)) db = db.base
  }
  if (!json) {
    // A driver cannot know the OIDs of user-defined arrays in advance. Cast
    // only the result, so sorting and DISTINCT still use enum/domain semantics.
    if ("extension" in db && "codec" in db && db.codec === Schema.String) return "text[]"
    if ("variant" in db && db.variant === "enum") return "text[]"
    return domainElement ? `${postgresParameterType(db)}[]` : undefined
  }
  // PostgreSQL array types don't constrain rank. A whole-array cast preserves
  // every dimension, unlike unnest, even when the declared type is bigint[].
  if (db.runtime === "bigintString") return "text[]"
  const item = postgresJsonSql(db)
  return item && { item, rank, text: true }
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
    ? postgresJsonSql(dbType)?.(sql) ?? sql
    : sql
}
