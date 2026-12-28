/**
 * Semantic guards over normalized executor errors. Preserve the original
 * error, query and dialect metadata. None of these predicates chooses a retry
 * policy or guesses a failure from human-readable text.
 */
import * as SqlError from "effect/sql/SqlError"
import { isDriverError } from "./internal/execution/driver-error.js"
import type { MysqlErrorDescriptor, MysqlErrorSymbol } from "./mysql/errors/catalog.js"
import type { KnownMysqlErrorBySymbol, UnknownMysqlCodeError, UnknownMysqlDriverError } from "./mysql/errors/normalize.js"
import type { PostgresSqlStateCode } from "./postgres/errors/catalog.js"
import type { KnownPostgresErrorByCode, UnknownPostgresDriverError, UnknownPostgresSqlStateError } from "./postgres/errors/normalize.js"
import type { SqliteErrorSymbol } from "./sqlite/errors/catalog.js"
import type { KnownSqliteErrorBySymbol, UnknownSqliteDriverError } from "./sqlite/errors/normalize.js"

type MysqlErrno<Key extends MysqlErrorSymbol> =
  MysqlErrorDescriptor<Key>["number"] extends `${infer N extends number}` ? N : never

type Known<Key extends PostgresSqlStateCode | MysqlErrorSymbol | SqliteErrorSymbol> =
  Key extends PostgresSqlStateCode ? KnownPostgresErrorByCode<Key> :
  Key extends MysqlErrorSymbol ? KnownMysqlErrorBySymbol<Key> & { readonly errno?: MysqlErrno<Key> } :
  Key extends SqliteErrorSymbol ? KnownSqliteErrorBySymbol<Key> & { readonly _tag: `@sqlite/${Lowercase<Key>}` } :
  never

const matches = (error: unknown, keys: readonly string[]) => {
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

const unique = [
  "23505",
  "ER_DUP_ENTRY", "ER_DUP_ENTRY_WITH_KEY_NAME", "ER_DUP_KEY", "ER_DUP_UNIQUE", "ER_DUP_UNKNOWN_IN_INDEX",
  "SQLITE_CONSTRAINT_UNIQUE", "SQLITE_CONSTRAINT_PRIMARYKEY", "SQLITE_CONSTRAINT_ROWID"
] as const

export type UniqueViolation = Known<typeof unique[number]>
/** A duplicate value violated a unique key, including primary keys. */
export const isUniqueViolation = <E>(error: E): error is E & UniqueViolation => matches(error, unique)

const foreignKey = [
  "23503",
  "ER_NO_REFERENCED_ROW", "ER_NO_REFERENCED_ROW_2", "ER_ROW_IS_REFERENCED", "ER_ROW_IS_REFERENCED_2",
  "SQLITE_CONSTRAINT_FOREIGNKEY"
] as const

export type ForeignKeyViolation = Known<typeof foreignKey[number]>
/** A referenced row was missing, or a dependent row prevented a change. */
export const isForeignKeyViolation = <E>(error: E): error is E & ForeignKeyViolation => matches(error, foreignKey)

const deadlock = ["40P01", "ER_LOCK_DEADLOCK"] as const
export type Deadlock = Known<typeof deadlock[number]>
/** A database reported a transaction deadlock. */
export const isDeadlock = <E>(error: E): error is E & Deadlock => matches(error, deadlock)

const serialization = ["40001"] as const
export type SerializationFailure = Known<typeof serialization[number]>
/** PostgreSQL reported a serialization failure. MySQL identifies its deadlock separately. */
export const isSerializationFailure = <E>(error: E): error is E & SerializationFailure => matches(error, serialization)

const contention = [
  "55P03", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_NOWAIT",
  "SQLITE_BUSY", "SQLITE_BUSY_RECOVERY", "SQLITE_BUSY_SNAPSHOT", "SQLITE_BUSY_TIMEOUT",
  "SQLITE_LOCKED", "SQLITE_LOCKED_SHAREDCACHE", "SQLITE_LOCKED_VTAB"
] as const

export type LockContention = Known<typeof contention[number]>
/** Lock acquisition failed or timed out, or SQLite reported a busy database. */
export const isLockContention = <E>(error: E): error is E & LockContention => matches(error, contention)

export type TransactionConflict = SerializationFailure | Deadlock | LockContention
/** Includes serialization failures, transaction deadlocks and lock contention. */
export const isTransactionConflict = <E>(error: E): error is E & TransactionConflict =>
  isSerializationFailure(error) || isDeadlock(error) || isLockContention(error)

const connection = [
  "08000", "08001", "08003", "08004", "08006", "08007", "08P01", "53300", "57P01", "57P02", "57P03",
  "CR_UNKNOWN_HOST", "CR_SOCKET_CREATE_ERROR", "CR_CONNECTION_ERROR", "CR_CONN_HOST_ERROR", "CR_IPSOCK_ERROR", "CR_SERVER_GONE_ERROR",
  "CR_SERVER_LOST", "CR_SERVER_LOST_EXTENDED", "CR_SERVER_HANDSHAKE_ERR",
  "ER_IPSOCK_ERROR", "ER_NET_READ_ERROR_FROM_PIPE", "ER_NEW_ABORTING_CONNECTION",
  "ER_ABORTING_CONNECTION", "ER_BAD_HOST_ERROR", "ER_CON_COUNT_ERROR", "ER_HANDSHAKE_ERROR",
  "ER_HOST_IS_BLOCKED", "ER_HOST_NOT_PRIVILEGED", "ER_SERVER_SHUTDOWN", "ER_TOO_MANY_USER_CONNECTIONS",
  "ER_NET_ERROR_ON_WRITE", "ER_NET_READ_ERROR", "ER_NET_READ_INTERRUPTED", "ER_NET_WRITE_INTERRUPTED",
  "SQLITE_CANTOPEN", "SQLITE_CANTOPEN_NOTEMPDIR", "SQLITE_CANTOPEN_ISDIR", "SQLITE_CANTOPEN_FULLPATH",
  "SQLITE_CANTOPEN_CONVPATH", "SQLITE_CANTOPEN_SYMLINK"
] as const
const network = [
  "EADDRNOTAVAIL", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME", "ECONNABORTED", "ECONNREFUSED", "ECONNRESET",
  "EHOSTDOWN", "EHOSTUNREACH", "ENETDOWN", "ENETRESET", "ENETUNREACH", "ENOTCONN", "ENOTFOUND",
  "EPIPE", "ESHUTDOWN", "ETIMEDOUT", "PROTOCOL_CONNECTION_LOST"
] as const
type NetworkCode = typeof network[number]
type NetworkError = { readonly code: NetworkCode }
// EPIPE has the shape of a SQLSTATE, so the PostgreSQL normalizer stores it
// on the unknown SQLSTATE variant. Other transport codes remain in the cause.
type PostgresTransport = { readonly code: Exclude<NetworkCode, "EPIPE"> }
type WrappedPostgresTransport = SqlError.SqlError & {
  readonly reason: SqlError.SqlErrorReason & { readonly cause: PostgresTransport }
}

const isNetworkError = (value: unknown): value is NetworkError =>
  typeof value === "object" && value !== null && "code" in value &&
  typeof value.code === "string" && (network as readonly string[]).includes(value.code)

export type ConnectionFailure =
  | Known<typeof connection[number]>
  | (UnknownMysqlCodeError & NetworkError)
  | (UnknownPostgresSqlStateError & { readonly code: "EPIPE" })
  | (UnknownPostgresDriverError & { readonly cause: PostgresTransport | WrappedPostgresTransport })
  | ((UnknownPostgresDriverError | UnknownMysqlDriverError | UnknownSqliteDriverError) & {
    readonly cause: SqlError.SqlError & { readonly reason: SqlError.ConnectionError }
  })

/** An open, connection or transport failure. The outcome of a write may be unknown. */
export const isConnectionFailure = <E>(error: E): error is E & ConnectionFailure => {
  if (matches(error, connection)) return true
  if (!isDriverError(error)) return false
  if (error._tag === "@mysql/unknown/code") return isNetworkError(error)
  if (error._tag === "@postgres/unknown/sqlstate") return error.code === "EPIPE"
  if (error._tag === "@postgres/unknown/driver" && isNetworkError(error.cause)) return true
  if (!SqlError.isSqlError(error.cause)) return false
  return error.cause.reason._tag === "ConnectionError" ||
    (error._tag === "@postgres/unknown/driver" && isNetworkError(error.cause.reason.cause))
}
