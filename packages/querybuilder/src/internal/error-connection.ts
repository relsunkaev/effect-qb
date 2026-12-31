import * as SqlError from "effect/sql/SqlError"
import { isDriverError } from "./execution/driver-error.js"
import { matches, type Known } from "./error-match.js"
import type { UnknownMysqlCodeError, UnknownMysqlDriverError } from "../mysql/errors/normalize.js"
import type { UnknownPostgresDriverError, UnknownPostgresSqlStateError } from "../postgres/errors/normalize.js"
import type { UnknownSqliteDriverError } from "../sqlite/errors/normalize.js"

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
