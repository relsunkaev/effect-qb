import type * as Renderer from "../../internal/renderer.js"
import {
  findMysqlErrorDescriptorsByNumberLoose,
  getMysqlErrorDescriptor,
  isMysqlErrorNumber,
  isMysqlErrorSymbol,
  type MysqlErrorDescriptor,
  type MysqlErrorNumber,
  type MysqlErrorSymbol,
  type MysqlErrorTag
} from "./catalog.js"
import {
  mysqlKnownErrorClassesBySymbol,
  type KnownMysqlErrorBySymbol as ExactKnownMysqlErrorBySymbol
} from "./generated.js"
import type {
  MysqlErrorFields,
  MysqlQueryContext
} from "./fields.js"
import type {
  MysqlErrorLike,
  MysqlKnownErrorBase
} from "./types.js"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const unwrapMysqlDriverCause = (cause: unknown): unknown => {
  let current = cause
  while (
    isRecord(current) &&
    "_tag" in current &&
    "cause" in current
  ) {
    current = current.cause
  }
  return current
}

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

/** Runtime guard for objects that look like MySQL driver errors. */
export const isMysqlErrorLike = (value: unknown): value is MysqlErrorLike =>
  isRecord(value) &&
  (
    typeof value.code === "string" ||
    typeof value.errno === "string" ||
    typeof value.errno === "number" ||
    typeof value.sqlState === "string" ||
    typeof value.sqlMessage === "string" ||
    typeof value.message === "string" ||
    typeof value.fatal === "boolean"
  )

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
): MysqlKnownErrorBase => {
  const ErrorClass = mysqlKnownErrorClassesBySymbol[descriptor.symbol]
  return new ErrorClass({
    message: errorMessageOf(raw),
    query,
    raw,
    ...normalizeFields(raw as Record<string, unknown>),
    sqlState: asString(raw.sqlState) ?? descriptor.sqlState
  }) as MysqlKnownErrorBase
}

/** Normalizes an unknown failure into a structured MySQL driver error. */
export const normalizeMysqlDriverError = (
  cause: unknown,
  query?: MysqlQueryContext | Renderer.RenderedQuery<any, "mysql">
): MysqlDriverError => {
  const normalizedCause = unwrapMysqlDriverCause(cause)
  const context = query === undefined
    ? undefined
    : "sql" in query
      ? { sql: query.sql, params: query.params }
      : query

  if (!isMysqlErrorLike(normalizedCause)) {
    return {
      _tag: "@mysql/unknown/driver",
      message: normalizedCause instanceof Error ? normalizedCause.message : "Unknown MySQL driver failure",
      query: context,
      cause
    } as UnknownMysqlDriverError
  }

  const descriptor = findDescriptor(normalizedCause)
  if (descriptor !== undefined) {
    return makeKnownMysqlError(descriptor, normalizedCause, context)
  }

  if (typeof normalizedCause.code === "string" || numberOf(normalizedCause) !== undefined) {
    return {
      _tag: "@mysql/unknown/code",
      code: asString(normalizedCause.code),
      errno: normalizedCause.errno,
      message: errorMessageOf(normalizedCause),
      query: context,
      raw: normalizedCause,
      ...normalizeFields(normalizedCause as Record<string, unknown>)
    } as UnknownMysqlCodeError
  }

  return {
    _tag: "@mysql/unknown/driver",
    message: errorMessageOf(normalizedCause),
    query: context,
    cause
  } as UnknownMysqlDriverError
}

/** Type guard for a MySQL catalog symbol. Raw errors narrow to their symbol. */
export function hasSymbol<Symbol extends MysqlErrorSymbol>(
  error: MysqlDriverError,
  symbol: Symbol
): error is KnownMysqlErrorBySymbol<Symbol>
export function hasSymbol<Symbol extends MysqlErrorSymbol>(error: unknown, symbol: Symbol): error is { readonly symbol: Symbol }
export function hasSymbol(error: unknown, symbol: MysqlErrorSymbol): boolean {
  return isRecord(error) && error.symbol === symbol
}

type RawErrno<Number extends string> = Number | (Number extends `${infer Value extends number}` ? Value : never)

/** Matches the catalog number of a normalized MySQL error or the number reported by a raw error. */
export function hasNumber<Number extends MysqlErrorNumber>(
  error: MysqlDriverError,
  number: Number
): error is KnownMysqlError & { readonly number: Number }
export function hasNumber<Number extends MysqlErrorNumber>(
  error: unknown,
  number: Number
): error is { readonly number: Number } | { readonly errno: RawErrno<Number> }
export function hasNumber(error: unknown, number: MysqlErrorNumber): boolean {
  if (!isRecord(error)) return false
  if (typeof error.number === "string") return error.number === number
  if (error._tag === "@mysql/unknown/code" || error._tag === "@mysql/unknown/driver") return false
  return error.errno === number || (typeof error.errno === "number" && String(error.errno) === number)
}
