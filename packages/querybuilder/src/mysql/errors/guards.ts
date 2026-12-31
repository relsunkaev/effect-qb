import type { MysqlErrorNumber, MysqlErrorSymbol } from "./catalog.js"
import type { KnownMysqlError, KnownMysqlErrorBySymbol, MysqlDriverError } from "./normalize.js"
import type { MysqlErrorLike } from "./types.js"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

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
