import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { Column, Query as Q, Table } from "#standard"
import * as Pg from "#postgres"
import * as Sqlite from "#sqlite"
import { unsafeAny, unsafeNever } from "../../helpers/unsafe.ts"

const items = Table.make("scoped_items", { id: Column.int().pipe(Column.primaryKey) })
const read = Q.select({ id: items.id }).pipe(Q.from(items), Q.orderBy(items.id))
const insert = (id: number) => Q.insert(items, { id })
const db = Sqlite.Executor.make()
const client = () => SqliteClient.layer({ filename: ":memory:", disableWAL: true })
const run = <A, E>(body: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(items))
    return yield* body
  }).pipe(Effect.provide(client())))

test("savepoints release on success, unwind to a named ancestor and preserve the outer transaction", async () => {
  const rows = await run(Effect.gen(function*() {
    yield* Sqlite.Transaction.run(tx => Effect.gen(function*() {
      yield* tx.execute(insert(1))
      const kept = yield* tx.savepoint("keep", point => point.execute(insert(2)))
      expect(Option.isSome(kept)).toBe(true)
      const removed = yield* tx.savepoint("outer", outer => Effect.gen(function*() {
        yield* outer.execute(insert(3))
        yield* outer.savepoint("inner", inner => Effect.gen(function*() {
          yield* inner.execute(insert(4))
          return yield* inner.rollbackTo("outer")
        }))
        throw new Error("the outer savepoint must be unwound")
      }))
      expect(Option.isNone(removed)).toBe(true)
      const swallowed = yield* tx.savepoint("outer", point => Effect.gen(function*() {
        yield* point.execute(insert(5))
        yield* Effect.ignore(point.rollbackTo("outer"))
      }))
      expect(Option.isNone(swallowed)).toBe(true)
      const failed = yield* tx.savepoint("duplicate", point => Effect.gen(function*() {
        yield* point.execute(insert(6))
        yield* point.execute(insert(1))
      })).pipe(Effect.result)
      expect(Result.isFailure(failed)).toBe(true)
      yield* tx.execute(insert(7))
    }))
    return yield* db.execute(read)
  }))
  expect(rows).toEqual([{ id: 1 }, { id: 2 }, { id: 7 }])
})

test("read-only policy survives savepoints and preparation, even when called from untyped code", async () => {
  const rows = await run(Sqlite.Transaction.run(tx => Effect.gen(function*() {
    const commit = yield* tx.execute(unsafeNever(Q.commit())).pipe(Effect.result)
    expect(Result.isFailure(commit) && commit.failure).toMatchObject({ _tag: "QueryPolicyError" })
    yield* tx.savepoint("read", point => Effect.gen(function*() {
      const failed = yield* point.prepare(unsafeAny(insert(1)) as typeof read).execute.pipe(Effect.result)
      expect(Result.isFailure(failed) && failed.failure).toMatchObject({ _tag: "QueryPolicyError" })
    }))
    return yield* tx.execute(read)
  }), { readOnly: true }))
  expect(rows).toEqual([])
})

test("prepared queries, cursor subscriptions and control calls expire with their own connection level", async () => {
  const rows = await run(Effect.gen(function*() {
    let write!: Effect.Effect<unknown, unknown, SqlClient.SqlClient>
    let stream!: Stream.Stream<unknown, unknown, SqlClient.SqlClient>
    let savepoint!: Effect.Effect<unknown, unknown, SqlClient.SqlClient>
    yield* Sqlite.Transaction.run(tx => Effect.gen(function*() {
      yield* tx.savepoint("short", point => Effect.sync(() => {
        write = unsafeAny(point.prepare(insert(1)).execute)
      }))
      stream = unsafeAny(tx.stream(read))
      savepoint = unsafeAny(tx.savepoint("reuse", () => Effect.void))
      const expired = yield* Effect.result(unsafeAny(write) as Effect.Effect<unknown, unknown>)
      expect(Result.isFailure(expired) && expired.failure).toMatchObject({ _tag: "QueryPolicyError", policy: "activeTransaction" })
      const other = yield* tx.execute(read).pipe(Effect.provide(client()), Effect.result)
      expect(Result.isFailure(other) && other.failure).toMatchObject({ _tag: "QueryPolicyError", policy: "activeTransaction" })
    }))
    const closed = yield* Stream.runCollect(stream).pipe(Effect.result)
    expect(Result.isFailure(closed) && closed.failure).toMatchObject({ _tag: "QueryPolicyError", policy: "activeTransaction" })
    const stale = yield* Effect.result(savepoint)
    expect(Result.isFailure(stale) && stale.failure).toMatchObject({ _tag: "TransactionScopeError", reason: "inactive" })
    return yield* db.execute(read)
  }))
  expect(rows).toEqual([])
})

test("an outer transaction rejects nesting and the wrong dialect before invoking the callback", async () => {
  await run(Effect.gen(function*() {
    const never = () => Effect.die("transaction body should not run")
    const nested = yield* Sqlite.Transaction.run(never).pipe(Sqlite.Executor.withTransaction, Effect.result)
    expect(Result.isFailure(nested) && nested.failure).toMatchObject({ _tag: "TransactionScopeError", reason: "nested-transaction" })
    const foreign = yield* Pg.Transaction.run(never).pipe(Effect.result)
    expect(Result.isFailure(foreign) && foreign.failure).toMatchObject({ _tag: "TransactionScopeError", reason: "wrong-dialect" })
  }))
})

test("interruption rolls back and releases the connection", async () => {
  const rows = await run(Effect.gen(function*() {
    const inserted = yield* Deferred.make<void>()
    const fiber = yield* Sqlite.Transaction.run(tx => Effect.gen(function*() {
      yield* tx.execute(insert(1))
      yield* Deferred.succeed(inserted, undefined)
      return yield* Effect.never
    })).pipe(Effect.forkChild)
    yield* Deferred.await(inserted)
    yield* Fiber.interrupt(fiber)
    return yield* Sqlite.Transaction.run(tx => tx.execute(read))
  }))
  expect(rows).toEqual([])
})

test("a rollback request never masks a failure in the same savepoint's finalizer", async () => {
  const exit = await run(Effect.exit(Sqlite.Transaction.run(tx => tx.savepoint("check", point =>
    point.rollbackTo("check").pipe(Effect.ensuring(Effect.die("failed cleanup")))
  ))))
  if (Exit.isSuccess(exit)) throw new Error("expected the cleanup failure")
  expect(exit.cause.reasons.map(reason => Cause.isDieReason(reason) ? reason.defect : reason)).toEqual(["failed cleanup"])
})

test("resources acquired by a callback finalize before releasing or rolling back its connection level", async () => {
  const rows = await run(Effect.gen(function*() {
    yield* Sqlite.Transaction.run(tx => Effect.gen(function*() {
      yield* tx.savepoint("release", point =>
        Effect.addFinalizer(() => point.execute(insert(1)).pipe(Effect.orDie)))
      yield* tx.savepoint("rollback", point => Effect.gen(function*() {
        yield* Effect.addFinalizer(() => point.execute(insert(2)).pipe(Effect.orDie))
        return yield* point.rollbackTo("rollback")
      }))
      expect(yield* tx.execute(read)).toEqual([{ id: 1 }])
      yield* Effect.addFinalizer(() => tx.execute(insert(3)).pipe(Effect.orDie))
    }))
    return yield* db.execute(read)
  }))
  expect(rows).toEqual([{ id: 1 }, { id: 3 }])
})

test("a parent cannot write through a concurrent child's savepoint", async () => {
  const rows = await run(Sqlite.Transaction.run(tx => Effect.gen(function*() {
    const opened = yield* Deferred.make<void>()
    const finish = yield* Deferred.make<void>()
    const child = yield* tx.savepoint("busy", point => Effect.gen(function*() {
      yield* point.execute(insert(1))
      yield* Deferred.succeed(opened, undefined)
      yield* Deferred.await(finish)
    })).pipe(Effect.forkScoped)
    yield* Deferred.await(opened)
    const concurrent = yield* Effect.result(tx.execute(insert(2)))
    expect(Result.isFailure(concurrent) && concurrent.failure).toMatchObject({ _tag: "QueryPolicyError" })
    yield* Deferred.succeed(finish, undefined)
    yield* Fiber.join(child)
    yield* tx.execute(insert(3))
    return yield* tx.execute(read)
  })))
  expect(rows).toEqual([{ id: 1 }, { id: 3 }])
})
