import type { SqliteErrorNumber, SqliteErrorSymbol } from "./catalog.js"
import type { KnownSqliteError, KnownSqliteErrorBySymbol, SqliteDriverError } from "./normalize.js"
import type { SqliteErrorLike } from "./types.js"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

/** Runtime guard for objects that look like SQLite driver errors. */
export const isSqliteErrorLike = (value: unknown): value is SqliteErrorLike =>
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

/** Type guard for a SQLite catalog symbol. Raw errors narrow to their symbol. */
export function hasSymbol<Symbol extends SqliteErrorSymbol>(
  error: SqliteDriverError,
  symbol: Symbol
): error is KnownSqliteErrorBySymbol<Symbol>
export function hasSymbol<Symbol extends SqliteErrorSymbol>(error: unknown, symbol: Symbol): error is { readonly symbol: Symbol }
export function hasSymbol(error: unknown, symbol: SqliteErrorSymbol): boolean {
  return isRecord(error) && error.symbol === symbol
}

type RawErrno<Number extends string> = Number | (Number extends `${infer Value extends number}` ? Value : never)

/** Matches the catalog number of a normalized SQLite error or the number reported by a raw error. */
export function hasNumber<Number extends SqliteErrorNumber>(
  error: SqliteDriverError,
  number: Number
): error is KnownSqliteError & { readonly number: Number }
export function hasNumber<Number extends SqliteErrorNumber>(
  error: unknown,
  number: Number
): error is { readonly number: Number } | { readonly errno: RawErrno<Number> }
export function hasNumber(error: unknown, number: SqliteErrorNumber): boolean {
  if (!isRecord(error)) return false
  if (typeof error.number === "string") return error.number === number
  if (error._tag === "@sqlite/unknown/code" || error._tag === "@sqlite/unknown/driver") return false
  return error.errno === number || (typeof error.errno === "number" && String(error.errno) === number)
}
