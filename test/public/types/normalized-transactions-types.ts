import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"
import * as Pg from "effect-qb/postgres"
import * as Mysql from "effect-qb/mysql"
import * as Sqlite from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

type UserError = { readonly _tag: "UserError", readonly code: "23505" }
type Service = { readonly name: "AppService" }
declare const program: Effect.Effect<42, UserError | SqlError.SqlError, Service>
const postgres = program.pipe(Pg.Executor.withNormalizedTransaction)
const mysql = program.pipe(Mysql.Executor.withNormalizedTransaction)
const sqlite = program.pipe(Sqlite.Executor.withNormalizedTransaction)
const isolated = program.pipe(Pg.Executor.withNormalizedTransaction({ isolationLevel: "serializable" }))
const direct = Pg.Executor.withNormalizedTransaction(program, { isolationLevel: "repeatable read" })
const raw = Pg.Executor.withTransaction(program)

type PgErrors = Expect<Equal<Effect.Error<typeof postgres>, Pg.Errors.PostgresDriverError | UserError>>
type MysqlErrors = Expect<Equal<Effect.Error<typeof mysql>, Mysql.Errors.MysqlDriverError | UserError>>
type SqliteErrors = Expect<Equal<Effect.Error<typeof sqlite>, Sqlite.Errors.SqliteDriverError | UserError>>
type Isolated = Expect<Equal<Effect.Error<typeof isolated>, Effect.Error<typeof postgres> | Pg.Executor.TransactionIsolationError>>
type BothForms = Expect<Equal<typeof direct, typeof isolated>>
type Raw = Expect<Equal<Effect.Error<typeof raw>, UserError | SqlError.SqlError>>
type Success = Expect<Equal<Effect.Success<typeof postgres | typeof mysql | typeof sqlite | typeof isolated>, 42>>
type Requirements = Expect<Equal<Effect.Services<typeof postgres | typeof mysql | typeof sqlite | typeof isolated>, Service | SqlClient.SqlClient>>

// @ts-expect-error isolation levels use the existing PostgreSQL names
Pg.Executor.withNormalizedTransaction({ isolationLevel: "snapshot" })
// @ts-expect-error PostgreSQL options cannot be supplied to the SQLite wrapper
Sqlite.Executor.withNormalizedTransaction({ isolationLevel: "serializable" })
// @ts-expect-error MySQL has no isolation setup option
Mysql.Executor.withNormalizedTransaction(program, { isolationLevel: "repeatable read" })
