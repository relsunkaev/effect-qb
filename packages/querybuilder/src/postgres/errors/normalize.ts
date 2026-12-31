import { markDriverError, unwrapDriverCause } from "../../internal/execution/driver-error.js"
import type * as Renderer from "../../internal/renderer.js"
import { isPostgresErrorLike, sqlStatePattern } from "./guards.js"
import {
  getPostgresErrorDescriptor,
  isPostgresSqlStateCode,
  postgresErrorClasses,
  type PostgresErrorClassCode,
  type PostgresSqlStateCode
} from "./catalog.js"
import {
  knownError,
  type KnownPostgresErrorByCode as ExactKnownPostgresErrorByCode
} from "./known-error.js"
import type {
  PostgresErrorFields,
  PostgresQueryContext
} from "./fields.js"
import type {
  PostgresErrorLike
} from "./types.js"

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value
  }
  if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

const normalizeFields = (error: Record<string, unknown>): PostgresErrorFields => ({
  severity: asString(error.severity),
  severityNonLocalized: asString(error.severityNonLocalized),
  detail: asString(error.detail),
  hint: asString(error.hint),
  position: asNumber(error.position),
  internalPosition: asNumber(error.internalPosition),
  internalQuery: asString(error.internalQuery),
  where: asString(error.where),
  schemaName: asString(error.schemaName) ?? asString(error.schema),
  tableName: asString(error.tableName) ?? asString(error.table),
  columnName: asString(error.columnName) ?? asString(error.column),
  dataTypeName: asString(error.dataTypeName) ?? asString(error.dataType),
  constraintName: asString(error.constraintName) ?? asString(error.constraint),
  file: asString(error.file),
  line: asNumber(error.line),
  routine: asString(error.routine)
})

export type { PostgresErrorLike } from "./types.js"

/** Structured known Postgres SQLSTATE error derived from the catalog. */
export type KnownPostgresError<Code extends PostgresSqlStateCode = PostgresSqlStateCode> =
  ExactKnownPostgresErrorByCode<Code>

/** Extracts the known Postgres error variant for a specific SQLSTATE code. */
export type KnownPostgresErrorByCode<Code extends PostgresSqlStateCode> = ExactKnownPostgresErrorByCode<Code>

/** Postgres-like error whose SQLSTATE is well-formed but not in the current catalog. */
export type UnknownPostgresSqlStateError = Readonly<{
  readonly _tag: "@postgres/unknown/sqlstate"
  readonly code: string
  readonly classCode: string
  readonly className?: string
  readonly message: string
  readonly query?: PostgresQueryContext
  readonly raw: PostgresErrorLike
} & PostgresErrorFields>

/** Fallback for non-Postgres driver failures in the Postgres executor path. */
export type UnknownPostgresDriverError = Readonly<{
  readonly _tag: "@postgres/unknown/driver"
  readonly message: string
  readonly query?: PostgresQueryContext
  readonly cause: unknown
}>

/** Any Postgres-specific driver failure surfaced by the Postgres executor. */
export type PostgresDriverError =
  | KnownPostgresError
  | UnknownPostgresSqlStateError
  | UnknownPostgresDriverError

const errorMessageOf = (error: PostgresErrorLike): string =>
  error.message ?? error.messagePrimary ?? "Postgres driver error"

const makeKnownPostgresError = (
  code: PostgresSqlStateCode,
  raw: PostgresErrorLike,
  query?: PostgresQueryContext
): KnownPostgresError => {
  const descriptor = getPostgresErrorDescriptor(code)
  return knownError(descriptor, {
    message: errorMessageOf(raw),
    query,
    raw,
    ...normalizeFields(raw as Record<string, unknown>)
  })
}

/** Normalizes an unknown failure into a structured Postgres driver error. */
export const normalizePostgresDriverError = (
  cause: unknown,
  query?: PostgresQueryContext | Renderer.RenderedQuery<any, "postgres">
): PostgresDriverError => {
  const normalizedCause = unwrapDriverCause(cause)
  const context = query === undefined
    ? undefined
    : "sql" in query
      ? { sql: query.sql, params: query.params }
      : query

  if (!isPostgresErrorLike(normalizedCause)) {
    return markDriverError({
      _tag: "@postgres/unknown/driver",
      message: normalizedCause instanceof Error ? normalizedCause.message : "Unknown Postgres driver failure",
      query: context,
      cause
    } as UnknownPostgresDriverError)
  }

  if (normalizedCause.code && isPostgresSqlStateCode(normalizedCause.code)) {
    return makeKnownPostgresError(normalizedCause.code, normalizedCause, context)
  }

  if (typeof normalizedCause.code === "string" && sqlStatePattern.test(normalizedCause.code)) {
    const classCode = normalizedCause.code.slice(0, 2)
    return markDriverError({
      _tag: "@postgres/unknown/sqlstate",
      code: normalizedCause.code,
      classCode,
      className: classCode in postgresErrorClasses
        ? postgresErrorClasses[classCode as PostgresErrorClassCode]
        : undefined,
      message: errorMessageOf(normalizedCause),
      query: context,
      raw: normalizedCause,
      ...normalizeFields(normalizedCause as Record<string, unknown>)
    } as UnknownPostgresSqlStateError)
  }

  return markDriverError({
    _tag: "@postgres/unknown/driver",
    message: errorMessageOf(normalizedCause),
    query: context,
    cause
  } as UnknownPostgresDriverError)
}
