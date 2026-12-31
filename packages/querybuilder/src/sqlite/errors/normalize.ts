import { markDriverError, unwrapDriverCause } from "../../internal/execution/driver-error.js"
import type * as Renderer from "../../internal/renderer.js"
import { isSqliteErrorLike } from "./guards.js"
import {
  findSqliteErrorDescriptorsByNumberLoose,
  getSqliteErrorDescriptor,
  isSqliteErrorSymbol,
  type SqliteErrorDescriptor,
  type SqliteErrorSymbol
} from "./catalog.js"
import type {
  SqliteErrorFields,
  SqliteQueryContext
} from "./fields.js"
import type {
  SqliteErrorLike,
  SqliteKnownErrorBase
} from "./types.js"

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined

const asBoolean = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined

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

const normalizeFields = (error: Record<string, unknown>): SqliteErrorFields => ({
  code: asString(error.code),
  errno: asNumber(error.errno),
  sqlState: asString(error.sqlState),
  sqlMessage: asString(error.sqlMessage),
  fatal: asBoolean(error.fatal),
  sql: asString(error.sql),
  syscall: asString(error.syscall),
  address: asString(error.address),
  port: asNumber(error.port),
  hostname: asString(error.hostname)
})

export type { SqliteErrorLike } from "./types.js"

/** Structured known SQLite error derived from the SQLite result-code catalog. */
export type KnownSqliteError<Symbol extends SqliteErrorSymbol = SqliteErrorSymbol> =
  SqliteKnownErrorBase & { readonly symbol: Symbol }

/** Extracts the normalized SQLite error variant for a specific symbol. */
export type KnownSqliteErrorBySymbol<Symbol extends SqliteErrorSymbol> = KnownSqliteError<Symbol>

/** SQLite-like error whose symbol or number is not in the current catalog. */
export type UnknownSqliteCodeError = Readonly<{
  readonly _tag: "@sqlite/unknown/code"
  readonly code?: string
  readonly errno?: string | number
  readonly message: string
  readonly query?: SqliteQueryContext
  readonly raw: SqliteErrorLike
} & SqliteErrorFields>

/** Fallback for non-SQLite driver failures in the SQLite executor path. */
export type UnknownSqliteDriverError = Readonly<{
  readonly _tag: "@sqlite/unknown/driver"
  readonly message: string
  readonly query?: SqliteQueryContext
  readonly cause: unknown
}>

/** Any SQLite-specific driver failure surfaced by the SQLite executor. */
export type SqliteDriverError =
  | KnownSqliteError
  | UnknownSqliteCodeError
  | UnknownSqliteDriverError

const errorMessageOf = (error: SqliteErrorLike): string =>
  error.sqlMessage ?? error.message ?? "SQLite driver error"

const numberOf = (error: SqliteErrorLike): string | undefined => {
  if (typeof error.errno === "number" && Number.isFinite(error.errno)) {
    return String(error.errno)
  }
  if (typeof error.errno === "string" && error.errno.trim() !== "") {
    return error.errno
  }
  return undefined
}

const descriptorForNumber = (number: string | undefined) => {
  if (number === undefined) return undefined
  const matches = findSqliteErrorDescriptorsByNumberLoose(number)
  return matches?.length === 1 ? matches[0] : undefined
}

const findDescriptor = (error: SqliteErrorLike): SqliteErrorDescriptor | undefined => {
  const code = typeof error.code === "string" && isSqliteErrorSymbol(error.code)
    ? getSqliteErrorDescriptor(error.code)
    : descriptorForNumber(error.code)
  const errno = descriptorForNumber(numberOf(error))
  if (!code) return errno

  // The low byte of an extended result is its primary code. An unrelated
  // errno must not override an explicit catalog entry.
  if (errno && Number(code.number) === (Number(errno.number) & 0xff)) return errno
  return code
}

const makeKnownSqliteError = (
  descriptor: SqliteErrorDescriptor,
  raw: SqliteErrorLike,
  query?: SqliteQueryContext
): SqliteKnownErrorBase => {
  const fields = normalizeFields(raw as Record<string, unknown>)
  return markDriverError({
    _tag: descriptor.tag,
    category: descriptor.category,
    number: descriptor.number,
    symbol: descriptor.symbol,
    messageTemplate: descriptor.messageTemplate,
    message: errorMessageOf(raw),
    query,
    raw,
    ...fields
  } as SqliteKnownErrorBase)
}

/** Normalizes an unknown failure into a structured SQLite driver error. */
export const normalizeSqliteDriverError = (
  cause: unknown,
  query?: SqliteQueryContext | Renderer.RenderedQuery<any, "sqlite">
): SqliteDriverError => {
  const normalizedCause = unwrapDriverCause(cause)
  const context = query === undefined
    ? undefined
    : "sql" in query
      ? { sql: query.sql, params: query.params }
      : query

  if (!isSqliteErrorLike(normalizedCause)) {
    return markDriverError({
      _tag: "@sqlite/unknown/driver",
      message: normalizedCause instanceof Error ? normalizedCause.message : "Unknown SQLite driver failure",
      query: context,
      cause
    } as UnknownSqliteDriverError)
  }

  const descriptor = findDescriptor(normalizedCause)
  if (descriptor !== undefined) {
    return makeKnownSqliteError(descriptor, normalizedCause, context)
  }

  if (typeof normalizedCause.code === "string" || numberOf(normalizedCause) !== undefined) {
    return markDriverError({
      _tag: "@sqlite/unknown/code",
      code: asString(normalizedCause.code),
      errno: normalizedCause.errno,
      message: errorMessageOf(normalizedCause),
      query: context,
      raw: normalizedCause,
      ...normalizeFields(normalizedCause as Record<string, unknown>)
    } as UnknownSqliteCodeError)
  }

  return markDriverError({
    _tag: "@sqlite/unknown/driver",
    message: errorMessageOf(normalizedCause),
    query: context,
    cause
  } as UnknownSqliteDriverError)
}
