import { deepStrictEqual } from "node:assert"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Column, Query as Q, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import { unsafeNever } from "../../helpers/unsafe.ts"
import { runMysql, runPostgres } from "./helpers.ts"

test("a scalar subquery inside a write can aggregate only its own rows", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_aggregate_writes (id int primary key, amount int) on commit drop")
    const t = Table.make("qb_aggregate_writes", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
    const row = { id: 1, amount: 3 }
    const inner = Q.select({ n: Q.count(t.id) })
    const minimum = Q.select({ value: Q.min(t.amount) })
    const local = Q.coalesce(Q.scalar(minimum.pipe(Q.from(t))), 0)
    const returning = { n: Q.scalar(inner.pipe(Q.from(t))) }
    const db = Pg.Executor.make()
    deepStrictEqual(yield* Pg.Bulk.insert(t, [row], { returning }), [{ n: "0" }])
    expect(yield* Pg.Bulk.upsert(t, [{ ...row, amount: 7 }], {
      target: "id", update: { amount: local }, returning: { amount: t.amount }
    })).toEqual([{ amount: 3 }])
    deepStrictEqual(yield* db.execute(Q.update(t, { amount: local }).pipe(Q.returning(returning))), [{ n: "1" }])

    const invalid = { n: unsafeNever(Q.scalar(inner)) }
    const amount = Q.coalesce(Q.scalar(minimum), 0)
    const update = { amount: unsafeNever(amount) }
    const where = unsafeNever(Q.gt(amount, 0))
    const render = Pg.Renderer.make().render
    for (const plan of [
      Q.insert(t, row).pipe(Q.returning(invalid)),
      Q.update(t, { amount: 1 }).pipe(Q.returning(invalid)),
      Q.delete(t).pipe(Q.returning(invalid)),
      Q.update(t, update),
      Q.upsert(t, row, "id", update),
      Q.insert(t, row).pipe(Q.onConflict("id", { update })),
      Q.insert(t, row).pipe(Pg.Query.onConflict("id", { update: { amount: 1 }, where })),
      Q.insert(t, row).pipe(Pg.Query.onConflict({ columns: ["id"], where }, { update: { amount: 1 } })),
      Q.update(t, { amount: 1 }).pipe(Q.where(where)),
      Q.delete(t).pipe(Q.where(where))
    ]) expect(() => render(unsafeNever(plan))).toThrow(/Aggregates are not allowed/)

    // MySQL writes have no RETURNING list. They still validate the write.
    const mysql = My.Renderer.make()
    expect(() => mysql.render(Q.update(t, update))).toThrow(/Aggregates are not allowed/)
    expect(() => mysql.render(Q.upsert(t, row, "id", update))).toThrow(/Aggregates are not allowed/)
    expect(() => mysql.render(Q.delete(t).pipe(Q.where(where)))).toThrow(/Aggregates are not allowed/)

    const badInsert = yield* Effect.flip(Pg.Bulk.insert(t, [{ id: 2, amount: 4 }], { returning: invalid }))
    const badUpdate = yield* Effect.flip(Pg.Bulk.upsert(t, [row], { target: "id", update }))
    for (const failure of [badInsert, badUpdate]) {
      expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    }
    deepStrictEqual(yield* db.execute(Q.delete(t).pipe(Q.returning(returning))), [{ n: "1" }])
  }))))

test("only a local aggregate input can keep EXCLUDED out of the write's grouping level", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_excluded_aggregates (id int primary key, amount int) on commit drop")
    const t = Table.make("qb_excluded_aggregates", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
    const s = Table.alias(t, "s")
    yield* Pg.Bulk.insert(t, [{ id: 1, amount: 3 }])
    const row = { id: 1, amount: 20 }
    const excluded = Q.excluded(t.amount)
    const min = Q.min(excluded)
    const inner = Q.select({ min })
    for (const input of [Q.scalar(inner), Q.scalar(inner.pipe(Q.from(s)))]) {
      const update = { amount: unsafeNever(Q.coalesce(input, 0)) }
      expect(() => Pg.Renderer.make().render(Q.upsert(t, row, "id", update))).toThrow(/Aggregates are not allowed/)
      const failure = yield* Effect.flip(Pg.Bulk.upsert(t, [row], { target: "id", update }))
      expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    }
    for (const [value, expected] of [
      [Q.min(Q.coalesce(s.amount, excluded)), 3],
      [min.pipe(Aggregate.filter(Q.gt(s.id, 0))), 20],
      [min.pipe(Aggregate.orderBy(s.id)), 20]
    ] as const) {
      const amount = Q.coalesce(Q.scalar(Q.select({ value }).pipe(Q.from(s))), 0)
      const result = yield* Pg.Bulk.upsert(t, [row], { target: "id", update: { amount }, returning: { amount: t.amount } })
      expect(result).toEqual([{ amount: expected }])
    }
  }))))

test("MERGE predicates and both actions reject aggregates owned by the write", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_agg_current (id int primary key, amount int) on commit drop")
    yield* sql.unsafe("create temporary table qb_agg_incoming (id int primary key, amount int) on commit drop")
    yield* sql.unsafe("insert into qb_agg_current values (1, 1)")
    yield* sql.unsafe("insert into qb_agg_incoming values (1, 7), (2, 9)")
    const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
    const t = Table.make("qb_agg_current", fields)
    const s = Table.make("qb_agg_incoming", fields)
    const on = Q.eq(t.id, s.id)
    const minimum = Q.select({ n: Q.min(s.amount) })
    const amount = Q.coalesce(Q.scalar(minimum), 0)
    const fromTarget = Q.isNotNull(Q.scalar(Q.select({ n: Q.min(t.amount) })))
    const predicate = Q.gt(amount, 0)
    const values = { id: s.id, amount: s.amount }
    const update = { amount: s.amount }
    for (const plan of [
      Q.merge(t, s, fromTarget, { whenMatched: { update } }),
      Q.merge(t, s, on, { whenMatched: { update, predicate: fromTarget } }),
      Q.merge(t, s, on, { whenMatched: { delete: true, predicate } }),
      Q.merge(t, s, on, { whenNotMatched: { predicate, values } }),
      Q.merge(t, s, on, { whenMatched: { update: { amount: unsafeNever(amount) } } }),
      Q.merge(t, s, on, { whenNotMatched: { values: { id: s.id, amount } } })
    ]) expect(() => Pg.Renderer.make().render(unsafeNever(plan))).toThrow(/Aggregates are not allowed in MERGE/)

    const local = Q.coalesce(Q.scalar(minimum.pipe(Q.from(s))), 0)
    const positive = Q.gt(local, 0)
    yield* Pg.Executor.make().execute(Q.merge(t, s, Q.all(on, positive), {
      whenMatched: { predicate: positive, update: { amount: local } },
      whenNotMatched: { predicate: positive, values: { id: s.id, amount: local } }
    }))
    expect(yield* sql.unsafe("select id, amount from qb_agg_current order by id")).toEqual([
      { id: 1, amount: 7 }, { id: 2, amount: 7 }
    ])
  }))))

test("MERGE and correlated write clauses validate both physical bindings", () => {
  const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
  const t = Table.make("current_items", fields)
  const s = Table.make("incoming_items", fields)
  const archive = Pg.Schema.make("archive")
  const other = archive.table("incoming_items", fields)
  const old = archive.table("current_items", fields)
  const on = Q.eq(t.id, s.id)
  const row = { id: 1, amount: 1 }
  const pg = Pg.Renderer.make()
  const invalid = /does not belong to the bound table/
  for (const plan of [
    Q.merge(t, s, Q.eq(t.id, other.id), { whenMatched: { update: { amount: s.amount } } }),
    Q.merge(t, s, on, { whenMatched: { update: { amount: other.amount } } }),
    Q.merge(t, s, on, { whenNotMatched: { values: { id: s.id, amount: other.amount } } }),
    Q.merge(t, s, on, { whenMatched: { delete: true, predicate: Q.gt(old.id, 0) } })
  ]) expect(() => pg.render(unsafeNever(plan))).toThrow(invalid)
  const one = Q.select({ amount: Q.literal(1) })
  for (const plan of [one.pipe(Q.orderBy(old.id)), one.pipe(Q.having(Q.gt(old.id, 0)))]) {
    const amount = unsafeNever(Q.coalesce(Q.scalar(plan), 0))
    expect(() => pg.render(Q.update(t, { amount }).pipe(Q.allowAllRows))).toThrow(invalid)
    expect(() => pg.render(Q.insert(t, row).pipe(Q.returning({ amount })))).toThrow(invalid)
    expect(() => pg.render(Q.upsert(t, row, "id", { amount }))).toThrow(invalid)
  }
})

test("MySQL multi-table writes bind physical tables in SET and WHERE", () =>
  runMysql(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = My.Executor.make()
    const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
    const t = Table.make("qb_binding_target", fields)
    const s = Table.make("qb_binding_input", fields)
    const foreign = Table.alias(Table.make("other", fields), "qb_binding_input")
    const pair = [t, s] as const
    const on = Q.eq(t.id, s.id)
    const render = My.Renderer.make().render
    const invalid = /does not belong to the bound table/
    const amount = unsafeNever(foreign.amount)
    expect(() => render(My.Query.update(pair, { qb_binding_target: { amount } }).pipe(Q.where(on)))).toThrow(invalid)
    expect(() => render(My.Query.delete(pair).pipe(Q.where(unsafeNever(Q.eq(t.id, foreign.id)))))).toThrow(invalid)
    const source = Table.make("qb_binding_extra", fields)
    const wrong = Table.alias(s, "qb_binding_extra")
    const deferred = My.Query.update(pair, { qb_binding_target: { amount: wrong.amount } }).pipe(Q.from(source), Q.where(on))
    expect(() => render(unsafeNever(deferred))).toThrow(invalid)

    yield* sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("create temporary table qb_binding_target (id int primary key, amount int)")
      yield* sql.unsafe("create temporary table qb_binding_input (id int primary key, amount int)")
      yield* sql.unsafe("create temporary table qb_binding_extra (id int primary key, amount int)")
      yield* sql.unsafe("insert into qb_binding_target values (1, 1)")
      yield* sql.unsafe("insert into qb_binding_input values (1, 2)")
      yield* sql.unsafe("insert into qb_binding_extra values (1, 3)")
      yield* db.execute(My.Query.update(pair, { qb_binding_target: { amount: s.amount } }).pipe(Q.where(on)))
      expect(yield* sql.unsafe("select amount from qb_binding_target")).toEqual([{ amount: 2 }])
      let reads = 0
      class Changes {
        readonly qb_binding_target = { amount: 8 }
        get qb_binding_input() { reads++; return { amount: 9 } }
      }
      yield* db.execute(My.Query.update(pair, new Changes()).pipe(Q.where(on)))
      expect(reads).toBe(1)
      expect(yield* sql.unsafe("select amount from qb_binding_input")).toEqual([{ amount: 9 }])
      yield* db.execute(My.Query.update(pair, { qb_binding_target: { amount: source.amount } }).pipe(Q.from(source), Q.where(on)))
      expect(yield* sql.unsafe("select amount from qb_binding_target")).toEqual([{ amount: 3 }])
      yield* db.execute(My.Query.delete(pair).pipe(Q.where(on)))
      expect(yield* sql.unsafe("select * from qb_binding_target")).toEqual([])
      expect(yield* sql.unsafe("select * from qb_binding_input")).toEqual([])
    }))
  })))
