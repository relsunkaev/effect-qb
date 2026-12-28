import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import { Column, Executor, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Lite from "effect-qb/sqlite"

const users = Table.make("users", { id: Column.int() })
const read = Q.select({ id: users.id }).pipe(Q.from(users))
const write = Q.delete(users)
const statement = Statement.make({ id: users.id }, ({ id }) => read.pipe(Q.where(Q.eq(users.id, id))))
const compiled = Pg.Compiler.compile(statement)
const bound = compiled.bind({ id: 7 })

const reader = Pg.Executor.make().pipe(
  Executor.withTracing(),
  Executor.readOnly,
  Pg.Executor.withObserver((event) => void event.rowCount),
  Pg.Executor.requireMutationFilter,
  Executor.withPolicy((analysis) => analysis.parameters <= 20)
)

const result = reader.execute(read)
const prepared = reader.prepare(compiled).execute({ id: 7 })
const direct = reader.prepare(statement).execute({ id: 7 })
const execution: Effect.Effect<
  ReadonlyArray<{ id: number }>,
  Pg.Executor.PostgresQueryError<typeof read> | Executor.QueryPolicyError,
  SqlClient.SqlClient
> = result
const executed: typeof execution[] = [prepared, direct, reader.execute(bound), reader.prepare(bound).execute]
void executed
// @ts-expect-error Observing a read cannot change its row type.
const wrong: Effect.Success<typeof prepared> = [{ id: "wrong" }]
// @ts-expect-error The SQL client service is still required.
const noContext: Effect.Effect<unknown, unknown> = prepared
// @ts-expect-error A policy can reject even an otherwise valid read.
const unguarded: Effect.Effect<unknown, Pg.Executor.PostgresQueryError<typeof read>, SqlClient.SqlClient> = result
// @ts-expect-error The prepared statement requires inputs.
reader.prepare(statement).execute()
// @ts-expect-error Compiled statement inputs keep their types.
reader.prepare(compiled).stream({ id: "wrong" })
// @ts-expect-error Missing statement inputs are rejected before execution.
reader.prepare(statement).executeResult({})
const extra = { id: 7, unintended: true }
// @ts-expect-error Additional parameter names are checked on variables too.
reader.prepare(statement).execute(extra)
// @ts-expect-error Compiled inputs keep exact parameter names.
reader.prepare(compiled).stream(extra)
// @ts-expect-error A PostgreSQL artifact cannot run on SQLite.
Lite.Executor.make().execute(bound)
// @ts-expect-error A PostgreSQL artifact cannot run on MySQL.
My.Executor.make().prepare(compiled)
// @ts-expect-error Read-only executors reject writes.
reader.execute(write)
// @ts-expect-error Metadata access cannot bypass read-only.
reader.executeResult(write)
// @ts-expect-error Preparation cannot bypass read-only.
reader.prepare(write)
// @ts-expect-error Compiling cannot bypass read-only.
reader.prepare(Pg.Compiler.compile(write))
// @ts-expect-error Binding cannot bypass read-only.
reader.execute(Pg.Compiler.compile(write).bind())
// @ts-expect-error SELECT FOR UPDATE locks rows.
reader.execute(read.pipe(Q.lock("update")))
// @ts-expect-error DDL is a write operation.
reader.execute(Q.createTable(users))
// @ts-expect-error The SQLite executor does not accept PostgreSQL EXPLAIN options.
Lite.Executor.make().pipe(Executor.readOnly).explain(read, { format: "json" })
// @ts-expect-error MySQL EXPLAIN ANALYZE cannot request JSON.
My.Executor.make().pipe(Executor.withTracing()).explain(read, { analyze: true, format: "json" })

const guarded = Pg.Executor.make().pipe(Executor.requireMutationFilter)
guarded.execute(write.pipe(Q.where(Q.eq(users.id, 1))))
const approved = write.pipe(Q.allowAllRows, Q.returning({ id: users.id }))
const deleted = guarded.execute(approved)
const ids: Effect.Success<typeof deleted> = [{ id: 1 }]
// @ts-expect-error The returning field remains a number.
const wrongId: Effect.Success<typeof deleted> = [{ id: "wrong" }]
const reset = Statement.make({ id: users.id }, ({ id }) => Q.update(users, { id }).pipe(Q.allowAllRows))
guarded.prepare(reset).execute({ id: 1 })
// @ts-expect-error Explicit intent preserves the statement parameter type.
guarded.prepare(reset).execute({ id: "wrong" })
// @ts-expect-error Explicit intent cannot override a read-only policy.
reader.prepare(approved)
// @ts-expect-error MySQL still lacks RETURNING.
My.Executor.make().execute(approved)
const truncated = Q.allowAllRows(Q.truncate(users))
My.Executor.make().execute(truncated)
// @ts-expect-error SQLite still lacks TRUNCATE.
Lite.Executor.make().execute(truncated)
Lite.Executor.make().execute(write.pipe(Q.allowAllRows))
// @ts-expect-error A SELECT cannot opt its nested writes in.
read.pipe(Q.allowAllRows)
// @ts-expect-error INSERT does not operate over existing rows.
Q.allowAllRows(Q.insert(users, { id: 1 }))
declare const condition: boolean
Q.allowAllRows(condition ? write : Q.update(users, { id: 1 }))
const conditional: typeof approved = approved.pipe(Q.when(condition, Q.allowAllRows))
const posts = Table.make("posts", { id: Column.int() })
const multi = My.Query.delete([users, posts] as const).pipe(Q.allowAllRows)
My.Executor.make().execute(multi)
// @ts-expect-error Explicit intent does not make a multi-table deletion portable.
guarded.execute(multi)
// @ts-expect-error Each branch must be an eligible mutation.
Q.allowAllRows(condition ? write : read)
// @ts-expect-error Prepared mutations cannot be streamed.
guarded.prepare(write).stream
// @ts-expect-error A bound mutation cannot be streamed.
guarded.stream(Pg.Compiler.compile(write).bind())
const compiledRead = Pg.Compiler.compile(read)
const staticHandle: typeof execution = reader.prepare(compiledRead).execute
void staticHandle
const removed = write.pipe(Q.returning({ id: users.id }), Q.with("removed"))
const nested = Q.select({ id: removed.id }).pipe(Q.from(removed))
// @ts-expect-error The source CTE performs a deletion.
reader.execute(nested)
// @ts-expect-error The source CTE performs a deletion.
reader.stream(nested)
// @ts-expect-error A compiled CTE still contains the nested write.
reader.prepare(Pg.Compiler.compile(nested))
const deletion = Statement.make({ id: users.id }, ({ id }) => write.pipe(Q.where(Q.eq(users.id, id))))
const preparedDelete = guarded.prepare(Pg.Compiler.compile(deletion))
const deleting = preparedDelete.executeResult({ id: 1 })
declare const blocked: Executor.QueryPolicyError
const policyFailure: Effect.Error<typeof deleting> = blocked
void policyFailure
// @ts-expect-error Guarding a prepared mutation preserves parameter types.
preparedDelete.execute({ id: "wrong" })
// @ts-expect-error A bound mutation cannot become read-only through preparation.
reader.prepare(Pg.Compiler.compile(deletion).bind({ id: 1 }))

declare const rows: Effect.Effect<readonly [], never, "custom-driver">
const namedOptions = {
  renderer: Pg.Renderer.make(),
  driver: Pg.Executor.driver(() => rows)
}
const customResult: Effect.Effect<unknown, unknown, "custom-driver"> =
  Pg.Executor.make(namedOptions).pipe(Executor.readOnly).execute(read)
void customResult

declare const mysqlDriver: My.Executor.Driver
// @ts-expect-error A driver cannot consume SQL from a different dialect.
Executor.fromDriver(Pg.Renderer.make(), mysqlDriver)
// @ts-expect-error A factory cannot relabel a different dialect's existing driver.
Pg.Executor.driver(mysqlDriver)
// @ts-expect-error The supplied dialect is authoritative even for the generic factory.
Executor.driver("postgres", mysqlDriver)

declare const pgDriver: Pg.Executor.Driver
const genericRead = Executor.fromDriver(Pg.Renderer.make(), pgDriver).execute(read)
const genericClient = Executor.fromSqlClient(Pg.Renderer.make()).prepare(statement).execute({ id: 1 })
declare const decodeFailure: Executor.RowDecodeError
const driverFailure: Effect.Error<typeof genericRead> = decodeFailure
const clientFailure: Effect.Error<typeof genericClient> = decodeFailure
void [driverFailure, clientFailure]

declare const custom: Pg.Executor.Executor
// @ts-expect-error A plan callback has no parameter binding channel.
custom.execute(bound)
// @ts-expect-error Only rendered driver executors can prepare named statements.
custom.prepare(statement)
