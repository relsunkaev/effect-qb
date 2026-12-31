import { isDriverError } from "./execution/driver-error.js"
import type { MysqlErrorDescriptor, MysqlErrorSymbol } from "../mysql/errors/catalog.js"
import type { KnownMysqlErrorBySymbol } from "../mysql/errors/normalize.js"
import type { PostgresSqlStateCode } from "../postgres/errors/catalog.js"
import type { KnownPostgresErrorByCode } from "../postgres/errors/normalize.js"
import type { SqliteErrorSymbol } from "../sqlite/errors/catalog.js"
import type { KnownSqliteErrorBySymbol } from "../sqlite/errors/normalize.js"

type MysqlErrno<Key extends MysqlErrorSymbol> =
  MysqlErrorDescriptor<Key>["number"] extends `${infer N extends number}` ? N : never

export type Known<Key extends PostgresSqlStateCode | MysqlErrorSymbol | SqliteErrorSymbol> =
  Key extends PostgresSqlStateCode ? KnownPostgresErrorByCode<Key> :
  Key extends MysqlErrorSymbol ? KnownMysqlErrorBySymbol<Key> & { readonly errno?: MysqlErrno<Key> } :
  Key extends SqliteErrorSymbol ? KnownSqliteErrorBySymbol<Key> & { readonly _tag: `@sqlite/${Lowercase<Key>}` } :
  never

export const matches = (error: unknown, keys: readonly string[]) => {
  if (!isDriverError(error)) return false
  if (error.symbol !== undefined) {
    if (!keys.includes(error.symbol)) return false
    // Catalog lookups trust the symbol. Semantic decisions also require
    // agreement with a reported errno, including SQLite primary codes.
    const errno = error.errno ?? error.raw?.errno
    if (errno === undefined || String(errno) === error.number) return true
    return error._tag.startsWith("@sqlite/") && (Number(error.number) & 0xff) === errno
  }
  // A MySQL or SQLite driver's opaque code can look like a SQLSTATE.
  return error._tag.startsWith("@postgres/") && error.code !== undefined && keys.includes(error.code)
}
