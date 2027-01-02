import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Stream from "effect/Stream"
import { Checked, Column, Query as Q, Table } from "#standard"
import * as Pg from "#postgres"
import * as Mysql from "#mysql"
import { unsafeNever } from "../../helpers/unsafe.ts"
import { runMysql, runPostgres } from "./helpers.ts"

const items = Table.make("qb_scoped_transaction", { id: Column.int().pipe(Column.primaryKey) })
const read = Q.select({ id: items.id }).pipe(Q.from(items), Q.orderBy(items.id))
const locked = read.pipe(Q.lock("update"))
const catalog = Pg.Schema.make("pg_catalog")

test("the scoped PostgreSQL transaction applies isolation and read-only mode before the first query", async () => {
  const settings = catalog.table("pg_settings", { name: Column.text(), setting: Column.text() })
  const inspect = Q.select({ name: settings.name, value: settings.setting }).pipe(
    Q.from(settings),
    Q.where(Q.in(settings.name, "transaction_isolation", "transaction_read_only")),
    Q.orderBy(settings.name)
  )
  const rows = await runPostgres(Pg.Transaction.run(tx => tx.execute(inspect), {
    isolationLevel: "serializable", readOnly: true
  }))
  expect(rows).toEqual([
    { name: "transaction_isolation", value: "serializable" },
    { name: "transaction_read_only", value: "on" }
  ])
})

test("PostgreSQL locks, cursor reads, dependent writes and early close use the transaction connection", async () => {
  const db = Pg.Executor.make()
  const cursors = catalog.table("pg_cursors", { name: Column.text() })
  const active = Q.select({ name: cursors.name }).pipe(Q.from(cursors), Q.where(Q.like(cursors.name, "effect_qb_%")))
  await runPostgres(Effect.acquireUseRelease(
    db.execute(Q.createTable(items)),
    () => Effect.gen(function*() {
      const outside = Pg.Transaction.requireScopeForLocks(db)
      const denied = yield* Effect.result(outside.execute(unsafeNever(locked)))
      expect(Result.isFailure(denied) && denied.failure).toMatchObject({
        _tag: "QueryPolicyError", policy: "requireScopeForLocks"
      })
      const transaction = yield* Pg.Transaction.run(tx => Effect.gen(function*() {
        yield* tx.insertMany(items, Array.from({ length: 520 }, (_, id) => ({ id })), { maxParameters: 150 })
        yield* tx.execute(locked)
        const seen: number[] = []
        yield* tx.stream(read).pipe(Stream.take(513), Stream.runForEach(row => Effect.gen(function*() {
          seen.push(row.id)
          if (row.id === 0 || row.id === 512) {
            expect((yield* tx.execute(active)).length).toBe(1)
            yield* tx.execute(Q.delete(items).pipe(Q.where(Q.eq(items.id, row.id))))
          }
        })))
        expect(seen.length).toBe(513)
        expect(yield* tx.execute(active)).toEqual([])
        expect((yield* tx.execute(read)).length).toBe(518)
        return yield* Effect.fail("rollback" as const)
      })).pipe(Effect.result)
      expect(Result.isFailure(transaction) && transaction.failure).toBe("rollback")
      expect(yield* db.execute(read)).toEqual([])
    }),
    () => db.execute(Q.dropTable(items)).pipe(Effect.orDie)
  ))
})

test("MySQL scoped row locks and named rollback leave only the outer write", async () => {
  const db = Mysql.Executor.make()
  await runMysql(Effect.acquireUseRelease(
    db.execute(Q.createTable(items)),
    () => Effect.gen(function*() {
      yield* Mysql.Transaction.run(tx => Effect.gen(function*() {
        yield* tx.execute(Q.insert(items, { id: 1 }))
        const saved = yield* tx.savepoint("nested", nested => Effect.gen(function*() {
          yield* nested.prepare(Q.insert(items, { id: 2 })).execute
          return yield* nested.rollbackTo("nested")
        }))
        expect(Option.isNone(saved)).toBe(true)
        expect(yield* tx.execute(locked)).toEqual([{ id: 1 }])
      }))
      expect(yield* db.execute(read)).toEqual([{ id: 1 }])
    }),
    () => db.execute(Q.dropTable(items)).pipe(Effect.orDie)
  ))
})

const project = Checked.project({
  connectedJoins: true, strictScalar: true, mutationFilter: true, deterministicPagination: true
})
const lookup = Q.select({ id: items.id }).pipe(Q.from(items), Q.where(Q.eq(items.id, 7)))
const single = Q.select({ id: project.Query.scalar(lookup) })

test("PostgreSQL project transactions enforce write filters before executing SQL", async () => {
  const db = Pg.Executor.make().pipe(project.executor)
  await runPostgres(Effect.acquireUseRelease(
    db.execute(Q.createTable(items)),
    () => Pg.Transaction.forProject(project)(tx => Effect.gen(function*() {
      yield* tx.execute(Q.insert(items, { id: 7 }))
      const dynamic = Q.scalar(Q.select(items.columns).pipe(Q.from(items), Q.limit(1)))
      const batch = yield* Effect.flip(tx.insertMany(items, [unsafeNever({ id: dynamic })]))
      expect(batch).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
      const failure = yield* Effect.flip(tx.execute(unsafeNever(Q.delete(items))))
      expect(failure).toMatchObject({ _tag: "QueryPolicyError", policy: "requireMutationFilter" })
      expect(yield* tx.execute(single)).toEqual([{ id: 7 }])
    }), { isolationLevel: "serializable" }),
    () => db.execute(Q.dropTable(items)).pipe(Effect.orDie)
  ))
})

test("MySQL project transactions check page order in prepared statements", async () => {
  const db = Mysql.Executor.make().pipe(project.executor)
  await runMysql(Effect.acquireUseRelease(
    db.execute(Q.createTable(items)),
    () => Mysql.Transaction.forProject(project)(tx => Effect.gen(function*() {
      yield* tx.execute(Q.insert(items, { id: 7 }))
      const page = Q.select(items.columns).pipe(Q.from(items), Q.limit(1))
      const failure = yield* Effect.flip(tx.execute(unsafeNever(page)))
      expect(failure).toMatchObject({ _tag: "QueryPolicyError", policy: "deterministicPagination" })
      expect(yield* tx.prepare(read.pipe(project.Query.limit(1))).execute).toEqual([{ id: 7 }])
    })),
    () => db.execute(Q.dropTable(items)).pipe(Effect.orDie)
  ))
})
