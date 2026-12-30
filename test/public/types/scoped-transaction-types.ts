import * as Effect from "effect/Effect"
import type * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { Column, Executor, Fragment, Query as Q, Statement, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Mysql from "effect-qb/mysql"
import * as Sqlite from "effect-qb/sqlite"

const items = Table.make("items", { id: Column.int(), name: Column.text() })
const read = Q.select({ id: items.id }).pipe(Q.from(items))
const locked = read.pipe(Q.lock("update"))
const write = Q.delete(items)
const returning = write.pipe(Q.returning({ id: items.id }))
const deleted = returning.pipe(Q.with("deleted"))
const nested = Q.select({ id: deleted.id }).pipe(Q.from(deleted))
const lookup = Statement.make({ id: items.id }, ({ id }) => read.pipe(Q.where(Q.eq(items.id, id))))
const raw = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "never" })`1`
const values = [{ id: 1, name: "one" }]

// Externally managed transactions keep their original APIs.
const db = Pg.Executor.make()
db.execute(Q.commit())
db.execute(Q.rollbackTo("external"))
db.execute(locked)
const outside = db.pipe(Pg.Transaction.requireScopeForLocks, Executor.withPolicy(() => true))
outside.execute(write)
outside.prepare(read)
// @ts-expect-error This executor reserves row locks for scoped transactions.
outside.execute(locked)
// @ts-expect-error Compiling the lock cannot circumvent the policy.
outside.prepare(Pg.Compiler.compile(locked))

const loadLocked = <Id, Names extends string>(tx: Pg.Transaction.Handle<Id, false, Names>) => tx.execute(locked)
// @ts-expect-error A plain executor cannot claim transaction identity.
loadLocked(db)

const writeItem = <Id>(tx: Sqlite.Transaction.Handle<Id>) => tx.execute(write)
const rollback = <Id>(tx: Sqlite.Transaction.Handle<Id, false, "missing">) => tx.rollbackTo("missing")
// @ts-expect-error A helper cannot upgrade a read-only handle.
Sqlite.Transaction.run(tx => writeItem(tx), { readOnly: true })
// @ts-expect-error A helper cannot introduce an undeclared savepoint.
Sqlite.Transaction.run(tx => rollback(tx))

const result = Pg.Transaction.run(tx => Effect.gen(function*() {
  const [first] = yield* loadLocked(tx)
  // @ts-expect-error Active transaction context cannot legalize a disallowed lock target.
  tx.execute(read.pipe(Q.distinct(), Q.lock("update")))
  const rows = yield* tx.prepare(lookup).execute({ id: 1 })
  // @ts-expect-error Prepared inputs keep their domain.
  tx.prepare(lookup).execute({ id: "invalid" })
  // @ts-expect-error Only the transaction owner may commit.
  tx.execute(Q.commit())
  // @ts-expect-error Even a compiled command cannot control the scoped transaction.
  tx.execute(Pg.Compiler.compile(Q.rollbackTo("external")).bind())
  // @ts-expect-error Savepoint names must be nonempty.
  tx.savepoint("", () => Effect.void)
  // @ts-expect-error There are no active savepoints here.
  tx.rollbackTo("none")
  yield* tx.insertMany(items, values)
  // @ts-expect-error Use the same parameter limit as bulk inserts.
  tx.insertMany(items, values, { maxParameters: 65536 })
  // @ts-expect-error Opt-in known width checks also apply in a transaction.
  tx.insertMany(items, values, { maxParameters: 1, checkRowWidth: true })
  const saved = yield* tx.savepoint("outer", point => Effect.gen(function*() {
    yield* loadLocked(point)
    // @ts-expect-error No second savepoint with this name can shadow the first.
    point.savepoint("outer", () => Effect.void)
    yield* point.savepoint("inner", inner => Effect.gen(function*() {
      if (first === undefined) return yield* inner.rollbackTo("outer")
      if (first.id === 0) return yield* inner.rollbackTo("inner")
      yield* inner.execute(write)
    }))
    // @ts-expect-error Completed savepoints have been released.
    point.rollbackTo("inner")
    return rows
  }))
  // @ts-expect-error Release on success and rollback both close the savepoint.
  tx.rollbackTo("outer")
  return saved
}), { isolationLevel: "serializable" })
const success: Effect.Effect<Option.Option<readonly { readonly id: number }[]>, unknown, SqlClient.SqlClient> = result
declare const uncertainName: "outer" | "inner"
Pg.Transaction.run(tx => {
  // @ts-expect-error A union of names does not identify one active boundary.
  tx.savepoint(uncertainName, () => Effect.void)
  return Effect.void
})
const isolation: Extract<Effect.Error<typeof result>, Pg.Executor.TransactionIsolationError> = {
  _tag: "TransactionIsolationError", isolationLevel: "serializable", reason: "nested-transaction"
}

Pg.Transaction.run(tx => Effect.gen(function*() {
  yield* tx.execute(read)
  yield* tx.prepare(Pg.Compiler.compile(lookup)).execute({ id: 1 })
  // @ts-expect-error Read-only mode rejects plain mutations.
  tx.execute(write)
  // @ts-expect-error Returning metadata cannot bypass read-only mode.
  tx.executeResult(returning)
  // @ts-expect-error A write inside a CTE is still a mutation.
  tx.execute(nested)
  // @ts-expect-error Binding a mutation cannot bypass read-only mode.
  tx.execute(Pg.Compiler.compile(write).bind())
  // @ts-expect-error A prepared mutation could execute later.
  tx.prepare(Pg.Compiler.compile(nested))
  // @ts-expect-error Locks are not pure reads.
  tx.execute(locked)
  // @ts-expect-error Opaque fragments cannot promise to be read-only.
  tx.execute(Q.select({ raw }))
  // @ts-expect-error The write path is absent on read-only handles.
  tx.insertMany(items, values)
  yield* tx.savepoint("inspect", point => {
    // @ts-expect-error Savepoints cannot upgrade their parent's mode.
    point.prepare(write)
    return point.execute(read)
  })
}), { readOnly: true, isolationLevel: "repeatable read" })

declare const mixedOptions: { readonly readOnly: true } | { readonly isolationLevel: "serializable" }
Pg.Transaction.run(tx => {
  // @ts-expect-error A possible read-only branch must restrict all writes.
  tx.prepare(write)
  return tx.execute(read)
}, mixedOptions)

declare const mode: boolean
Sqlite.Transaction.run(tx => {
  // @ts-expect-error A dynamic access mode is not authorization to write.
  tx.execute(write)
  // @ts-expect-error SQLite cannot lock individual rows.
  tx.execute(locked)
  return tx.execute(read)
}, { readOnly: mode })
Mysql.Transaction.run(tx => {
  // @ts-expect-error MySQL can implicitly commit DDL.
  tx.execute(Q.createTable(items))
  // @ts-expect-error TRUNCATE can also implicitly commit.
  tx.execute(Q.truncate(items))
  return tx.execute(locked)
})
// @ts-expect-error Isolation belongs to the outermost transaction.
Pg.Transaction.run(() => Pg.Transaction.run(tx => tx.execute(read), { isolationLevel: "serializable" }))
// @ts-expect-error An ambient bulk insert does not have the callback's scoped connection.
Pg.Transaction.run(() => Pg.Executor.insertMany(items, values), { readOnly: true })
// @ts-expect-error A cursor cannot escape its transaction.
Pg.Transaction.run(tx => Effect.succeed(tx.stream(read)))
// @ts-expect-error Prepared handles cannot escape either.
Pg.Transaction.run(tx => Effect.succeed(tx.prepare(read)))
// @ts-expect-error A parent cursor cannot be consumed in another transaction level.
Pg.Transaction.run(tx => tx.savepoint("child", () => Stream.runCollect(tx.stream(read))))
// @ts-expect-error Only PostgreSQL offers isolation settings.
Mysql.Transaction.run(() => Effect.void, { readOnly: true, isolationLevel: "serializable" })
// @ts-expect-error Only PostgreSQL offers isolation settings.
Sqlite.Transaction.run(() => Effect.void, { isolationLevel: "serializable" })
// @ts-expect-error PostgreSQL accepts only modeled isolation levels.
Pg.Transaction.run(() => Effect.void, { isolationLevel: "snapshot" })

interface ApplicationService { readonly service: "application" }
declare const dependency: Effect.Effect<void, "application-error", ApplicationService>
const streamed = Pg.Transaction.run(tx => Effect.gen(function*() {
  yield* dependency
  yield* Stream.runForEach(tx.stream(read), row => tx.execute(Q.delete(items).pipe(Q.where(Q.eq(items.id, row.id)))))
}))
// @ts-expect-error No isolation level was set, so isolation setup cannot fail.
const noIsolation: Extract<Effect.Error<typeof streamed>, Pg.Executor.TransactionIsolationError> = isolation
const required: Effect.Effect<void, "application-error" | Pg.Executor.PostgresExecutorError | Pg.Executor.PostgresQueryError<typeof read> |
  Pg.Transaction.TransactionScopeError | Executor.QueryPolicyError, ApplicationService | SqlClient.SqlClient> = streamed
