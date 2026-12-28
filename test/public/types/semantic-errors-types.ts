import * as Effect from "effect/Effect"
import * as Errors from "effect-qb/errors"
import type * as Pg from "effect-qb/postgres"
import type * as Mysql from "effect-qb/mysql"
import type * as Sqlite from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T
type UserError = { readonly _tag: "UserError", readonly code: "23505" }
type Duplicate = Pg.Errors.KnownPostgresErrorByCode<"23505"> & { readonly traceId: "duplicate" }
type Key = Mysql.Errors.KnownMysqlErrorBySymbol<"ER_NO_REFERENCED_ROW_2">
type Busy = Sqlite.Errors.KnownSqliteErrorBySymbol<"SQLITE_BUSY_SNAPSHOT">
declare const error: Duplicate | Key | Busy | UserError

if (Errors.isUniqueViolation(error)) {
  const traceId: "duplicate" = error.traceId
  const constraint: string | undefined = error.constraintName
  // @ts-expect-error this input union has no MySQL or SQLite duplicate
  void error.symbol
} else {
  const remaining: UserError | Key | Busy = error
}
if (Errors.isForeignKeyViolation(error)) {
  const number: "1452" = error.number
  const tag: "@mysql/server/no-referenced-row-2" = error._tag
}
if (Errors.isTransactionConflict(error)) {
  const symbol: "SQLITE_BUSY_SNAPSHOT" = error.symbol
  const tag: "@sqlite/sqlite_busy_snapshot" = error._tag
}
declare const unknownError: unknown
if (Errors.isSerializationFailure(unknownError)) {
  const pg: Pg.Errors.SerializationFailureError = unknownError
  const state: "40001" = pg.code
}
declare const mysql: Mysql.Errors.MysqlDriverError
if (Errors.isDeadlock(mysql)) {
  const number: "1213" = mysql.number
  const symbol: "ER_LOCK_DEADLOCK" = mysql.symbol
  // @ts-expect-error PostgreSQL fields cannot be inferred on MySQL errors
  void mysql.constraintName
}
declare const sqlite: Sqlite.Errors.SqliteDriverError
if (Errors.isLockContention(sqlite)) {
  const sqliteSymbol: `SQLITE_BUSY${string}` | `SQLITE_LOCKED${string}` = sqlite.symbol
}
declare const pg: Pg.Errors.PostgresDriverError
if (Errors.isUniqueViolation(pg)) {
  const code: "23505" = pg.code
  const condition: "unique_violation" = pg.condition
}
if (Errors.isConnectionFailure(pg)) {
  // @ts-expect-error a PostgreSQL error cannot acquire a MySQL symbol
  void pg.symbol
}
declare const work: Effect.Effect<number, Duplicate | Key | UserError>
const recovered = work.pipe(Effect.catchIf(Errors.isUniqueViolation, (duplicate) => {
  const traceId: "duplicate" = duplicate.traceId
  return Effect.succeed(0)
}))
type Remaining = Expect<Equal<Effect.Error<typeof recovered>, Key | UserError>>

type ConnectionStates = Pg.Errors.KnownPostgresErrorByCode<"08007" | "08P01">
type BrokenPipe = Pg.Errors.UnknownPostgresSqlStateError & { readonly code: "EPIPE", readonly operation: "write" }
type Timeout = Mysql.Errors.UnknownMysqlCodeError & { readonly code: "ETIMEDOUT" }
type DnsFailure = Pg.Errors.UnknownPostgresDriverError & { readonly cause: { readonly code: "ENOTFOUND" | "EAI_AGAIN" } }
type Disconnected = ConnectionStates | BrokenPipe | Timeout | DnsFailure
declare const connection: Disconnected | UserError
if (Errors.isConnectionFailure(connection)) {
  const narrowed: Disconnected = connection
  if (narrowed._tag === "@postgres/unknown/sqlstate") {
    const operation: "write" = narrowed.operation
  }
} else {
  const remaining: UserError = connection
}
declare const pgState: Pg.Errors.UnknownPostgresSqlStateError
if (Errors.isConnectionFailure(pgState)) {
  type PipeOnly = Expect<Equal<typeof pgState.code, "EPIPE">>
}
declare const mysqlCode: Mysql.Errors.UnknownMysqlCodeError
if (Errors.isConnectionFailure(mysqlCode)) {
  type RequiredTransport = "ETIMEDOUT" | "EPIPE" | "ENOTFOUND" | "EAI_AGAIN"
  type IncludesNetwork = Expect<Equal<Extract<typeof mysqlCode.code, RequiredTransport>, RequiredTransport>>
  // @ts-expect-error arbitrary codes are not transport failures
  const notTransport: typeof mysqlCode.code = "ER_LOCK_WAIT_TIMEOUT"
}
