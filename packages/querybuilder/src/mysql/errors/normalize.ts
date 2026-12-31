import { markDriverError, unwrapDriverCause } from "../../internal/execution/driver-error.js"
import type * as Renderer from "../../internal/renderer.js"
import { isMysqlErrorLike } from "./guards.js"
import {
  findMysqlErrorDescriptorsByNumberLoose,
  getMysqlErrorDescriptor,
  isMysqlErrorNumber,
  isMysqlErrorSymbol,
  type MysqlErrorDescriptor,
  type MysqlErrorSymbol
} from "./catalog.js"
import { makeKnownError, type KnownMysqlErrorBySymbol as ExactKnownMysqlErrorBySymbol } from "./known-error.js"
import type {
  MysqlErrorFields,
  MysqlQueryContext
} from "./fields.js"
import type {
  MysqlErrorLike,
  MysqlKnownErrorBase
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

const normalizeFields = (error: Record<string, unknown>): MysqlErrorFields => ({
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

export type { MysqlErrorLike } from "./types.js"

/** Structured known MySQL error derived from the generated official catalog. */
export type KnownMysqlError<Symbol extends MysqlErrorSymbol = MysqlErrorSymbol> =
  [MysqlErrorSymbol] extends [Symbol]
    ? MysqlKnownErrorBase
    : ExactKnownMysqlErrorBySymbol<Symbol>

/** Extracts the normalized MySQL error variant for a specific symbol. */
export type KnownMysqlErrorBySymbol<Symbol extends MysqlErrorSymbol> = ExactKnownMysqlErrorBySymbol<Symbol>

/** MySQL-like error whose symbol or number is not in the current catalog. */
export type UnknownMysqlCodeError = Readonly<{
  readonly _tag: "@mysql/unknown/code"
  readonly code?: string
  readonly errno?: string | number
  readonly message: string
  readonly query?: MysqlQueryContext
  readonly raw: MysqlErrorLike
} & MysqlErrorFields>

/** Fallback for non-MySQL driver failures in the MySQL executor path. */
export type UnknownMysqlDriverError = Readonly<{
  readonly _tag: "@mysql/unknown/driver"
  readonly message: string
  readonly query?: MysqlQueryContext
  readonly cause: unknown
}>

/** Any MySQL-specific driver failure surfaced by the MySQL executor. */
export type MysqlDriverError =
  | KnownMysqlError
  | UnknownMysqlCodeError
  | UnknownMysqlDriverError

const errorMessageOf = (error: MysqlErrorLike): string =>
  error.sqlMessage ?? error.message ?? "MySQL driver error"

const numberOf = (error: MysqlErrorLike): string | undefined => {
  if (typeof error.errno === "number" && Number.isFinite(error.errno)) {
    return String(error.errno)
  }
  if (typeof error.errno === "string" && error.errno.trim() !== "") {
    return error.errno
  }
  return undefined
}

const findDescriptor = (error: MysqlErrorLike): MysqlErrorDescriptor | undefined => {
  if (typeof error.code === "string" && isMysqlErrorSymbol(error.code)) {
    return getMysqlErrorDescriptor(error.code)
  }
  if (typeof error.code === "string" && isMysqlErrorNumber(error.code)) {
    const matches = findMysqlErrorDescriptorsByNumberLoose(error.code)
    if (matches?.length === 1) {
      return matches[0]
    }
  }
  const number = numberOf(error)
  if (number !== undefined) {
    const matches = findMysqlErrorDescriptorsByNumberLoose(number)
    if (!matches || matches.length === 0) {
      return undefined
    }
    if (matches.length === 1) {
      return matches[0]
    }
    if (typeof error.code === "string") {
      return matches.find((descriptor) => descriptor.symbol === error.code)
    }
  }
  return undefined
}

const makeKnownMysqlError = (
  descriptor: MysqlErrorDescriptor,
  raw: MysqlErrorLike,
  query?: MysqlQueryContext
): MysqlKnownErrorBase =>
  makeKnownError(descriptor, {
    message: errorMessageOf(raw),
    query,
    raw,
    ...normalizeFields(raw as Record<string, unknown>),
    sqlState: asString(raw.sqlState) ?? descriptor.sqlState
  })

/** Normalizes an unknown failure into a structured MySQL driver error. */
export const normalizeMysqlDriverError = (
  cause: unknown,
  query?: MysqlQueryContext | Renderer.RenderedQuery<any, "mysql">
): MysqlDriverError => {
  const normalizedCause = unwrapDriverCause(cause)
  const context = query === undefined
    ? undefined
    : "sql" in query
      ? { sql: query.sql, params: query.params }
      : query

  if (!isMysqlErrorLike(normalizedCause)) {
    return markDriverError({
      _tag: "@mysql/unknown/driver",
      message: normalizedCause instanceof Error ? normalizedCause.message : "Unknown MySQL driver failure",
      query: context,
      cause
    } as UnknownMysqlDriverError)
  }

  const descriptor = findDescriptor(normalizedCause)
  if (descriptor !== undefined) {
    return makeKnownMysqlError(descriptor, normalizedCause, context)
  }

  if (typeof normalizedCause.code === "string" || numberOf(normalizedCause) !== undefined) {
    return markDriverError({
      _tag: "@mysql/unknown/code",
      code: asString(normalizedCause.code),
      errno: normalizedCause.errno,
      message: errorMessageOf(normalizedCause),
      query: context,
      raw: normalizedCause,
      ...normalizeFields(normalizedCause as Record<string, unknown>)
    } as UnknownMysqlCodeError)
  }

  return markDriverError({
    _tag: "@mysql/unknown/driver",
    message: errorMessageOf(normalizedCause),
    query: context,
    cause
  } as UnknownMysqlDriverError)
}
