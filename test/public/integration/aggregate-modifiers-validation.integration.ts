import { deepStrictEqual } from "node:assert"
import { test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Column, Fragment, Query as Q, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL computes a window over distinct array counts per group", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_window_inputs (id int, samples int[]) on commit drop")
    yield* sql.unsafe("insert into qb_window_inputs values (1, '{1}'), (1, '{1}'), (1, '{2}'), (2, '{1}')")
    const t = Table.make("qb_window_inputs", { id: Column.int(), samples: Column.int().pipe(Pg.Column.array()) })
    const n = Q.count(t.samples).pipe(Aggregate.distinct)
    const total = Q.over(Pg.Function.sum(n))
    const db = Pg.Executor.make()
    deepStrictEqual(yield* db.execute(Q.select({ total }).pipe(Q.from(t))), [{ total: "2" }])
    const groups = Q.select({ id: t.id, n, total }).pipe(Q.from(t), Q.groupBy(t.id), Q.orderBy(t.id))
    deepStrictEqual(yield* db.execute(groups), [{ id: 1, n: "2", total: "3" }, { id: 2, n: "1", total: "3" }])
  })))))

test("PostgreSQL orders DISTINCT timestamp values before encoding the JSON result", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_distinct_times (created timestamp) on commit drop")
    yield* sql.unsafe("insert into qb_distinct_times values ('2026-01-02'), ('2026-01-01'), ('2026-01-02')")
    const t = Table.make("qb_distinct_times", { created: Column.timestamp() })
    const times = Pg.Function.jsonbAgg(t.created).pipe(Aggregate.distinct, Aggregate.orderBy(t.created))
    const rows = yield* Pg.Executor.make().execute(Q.select({ times }).pipe(Q.from(t)))
    deepStrictEqual(rows, [{ times: ["2026-01-01T00:00:00", "2026-01-02T00:00:00"] }])
  })))))

test("PostgreSQL accepts grouped scalar functions and grouped aggregates inside a window", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_window_calls (id int, v int) on commit drop")
    yield* sql.unsafe("insert into qb_window_calls values (1, 2), (1, 3), (2, 2)")
    const t = Table.make("qb_window_calls", { id: Column.int(), v: Column.int() })
    const plus = Pg.Function.define({ name: "int4pl", parameters: [Type.int(), Type.int()], returns: Type.int() })
    const n = Q.over(Q.count(plus(Q.max(t.v), t.id)))
    const first = Pg.Function.firstValue(Q.max(t.v), { orderBy: [{ value: t.id }] })
    const rows = yield* Pg.Executor.make().execute(Q.select({ n, first }).pipe(Q.from(t), Q.groupBy(t.id)))
    deepStrictEqual(rows, [{ n: "2", first: 3 }, { n: "2", first: 3 }])
  })))))

test("PostgreSQL groups correlated aggregate calls and accepts expressions of grouped sort keys", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_correlated_counts (id int, v int) on commit drop")
    yield* sql.unsafe("insert into qb_correlated_counts values (1, 2), (1, 3), (2, 4)")
    const t = Table.make("qb_correlated_counts", { id: Column.int(), v: Column.int() })
    const sibling = Table.alias(t, "sibling")
    const outer = Q.scalar(Q.select({ n: Q.count(t.v).pipe(Aggregate.distinct) }))
    const windowed = Q.over(Q.count(outer))
    const first = Pg.Function.firstValue(Q.max(t.v), { orderBy: [{ value: Q.coalesce(t.id, 0) }] })
    const query = Q.select({ id: t.id, outer, windowed, first }).pipe(Q.from(t), Q.groupBy(t.id), Q.orderBy(t.id))
    const db = Pg.Executor.make()
    deepStrictEqual(yield* db.execute(query), [
      { id: 1, outer: "2", windowed: "2", first: 3 },
      { id: 2, outer: "1", windowed: "2", first: 3 }
    ])
    const local = Q.scalar(Q.select({ n: Q.count(sibling.v).pipe(Aggregate.distinct) }).pipe(Q.from(sibling)))
    const sorted = Q.over(Q.count(t.v), { orderBy: [{ value: local }] })
    deepStrictEqual(yield* db.execute(Q.select({ sorted }).pipe(Q.from(t))), [{ sorted: "3" }, { sorted: "3" }, { sorted: "3" }])
    const nested = Q.select({ n: Q.count(local) }).pipe(Q.from(t), Q.where(Q.isNotNull(local)))
    deepStrictEqual(yield* db.execute(nested), [{ n: "3" }])
    const explicit = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "maybe", kind: "aggregate" })
    const fragment = Q.scalar(Q.select({ n: explicit`max(${t.v})` }))
    const ordered = Q.scalar(Q.select({ n: Q.count(t.v) }).pipe(Q.from(sibling), Q.orderBy(sibling.id), Q.limit(1)))
    const plus = Pg.Function.define({ name: "int4pl", parameters: [Type.int(), Type.int()], returns: Type.int() })
    const mixed = Q.scalar(Q.select({ n: plus(Q.max(t.v), sibling.id) }).pipe(Q.from(sibling), Q.orderBy(sibling.id), Q.limit(1)))
    const ranked = Q.over(Q.count(t.id), { orderBy: [{ value: outer }] })
    const grouped = Q.select({ id: t.id, fragment, ordered, mixed, ranked }).pipe(Q.from(t), Q.groupBy(t.id), Q.orderBy(t.id))
    deepStrictEqual(yield* db.execute(grouped), [
      { id: 1, fragment: 3, ordered: "2", mixed: 4, ranked: "2" },
      { id: 2, fragment: 4, ordered: "1", mixed: 5, ranked: "1" }
    ])
    const max = Q.max(t.v).pipe(Aggregate.distinct)
    const hidden = Q.scalar(Q.select({ n: max }))
    const vals = Q.select({ v: sibling.v }).pipe(Q.from(sibling))
    const childFilter = Aggregate.filter(Q.gt(hidden, 0))
    const children = Q.select({
      id: t.id, direct: Q.inSubquery(max, vals), member: Q.inSubquery(hidden, vals),
      childWindow: Q.scalar(Q.select({ n: Q.over(Q.count(t.id).pipe(childFilter)) })),
      childWhere: Q.exists(vals.pipe(Q.where(Q.gt(sibling.id, hidden)))),
      childFilter: Q.scalar(Q.select({ n: Q.count(sibling.v).pipe(childFilter) }).pipe(Q.from(sibling))),
      childOrder: Q.scalar(Q.select({ n: Q.count(sibling.v).pipe(Aggregate.orderBy(hidden)) }).pipe(Q.from(sibling))),
      fallback: Q.coalesce(hidden, 0), rank: Q.rank({ orderBy: [{ value: hidden }] })
    }).pipe(Q.from(t), Q.groupBy(t.id), Q.orderBy(t.id))
    deepStrictEqual(yield* db.execute(children), [
      { id: 1, direct: true, member: true, childWindow: "1", childWhere: false, childFilter: "3", childOrder: "3", fallback: 3, rank: "1" },
      { id: 2, direct: true, member: true, childWindow: "1", childWhere: false, childFilter: "3", childOrder: "3", fallback: 4, rank: "2" }
    ])
    const filtered = Q.scalar(Q.select({ n: Q.count(t.v).pipe(Aggregate.filter(Q.gt(sibling.id, 0))) }).pipe(Q.from(sibling)))
    const rows = yield* db.execute(Q.select({ id: t.id, local, filtered }).pipe(Q.from(t), Q.orderBy(t.id)))
    deepStrictEqual(rows, [
      { id: 1, local: "3", filtered: "3" },
      { id: 1, local: "3", filtered: "3" },
      { id: 2, local: "3", filtered: "3" }
    ])
  })))))

test("PostgreSQL evaluates aggregates owned by the LATERAL body, including nested subqueries", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_lateral_groups (id int, v int) on commit drop")
    yield* sql.unsafe("insert into qb_lateral_groups values (1, 1), (1, 3), (2, 2)")
    const t = Table.make("qb_lateral_groups", { id: Column.int(), v: Column.int() })
    const s = Table.alias(t, "s")
    const related = Q.select({ id: t.id, max: Q.max(s.v).pipe(Aggregate.distinct) }).pipe(
      Q.from(s), Q.where(Q.eq(t.id, s.id)), Q.lateral("related")
    )
    const localFilter = Q.select({ max: Q.max(t.v).pipe(Aggregate.filter(Q.gt(s.id, 0))) }).pipe(
      Q.from(s), Q.lateral("local_filter")
    )
    const nestedMax = Q.scalar(Q.select({ n: Q.max(s.v) }))
    const nested = Q.select({ nestedMax }).pipe(Q.from(s), Q.lateral("nested_max"))
    const query = Q.select({ id: related.id, max: related.max, filtered: localFilter.max, nested: nested.nestedMax }).pipe(
      Q.from(t), Q.crossJoin(related), Q.crossJoin(localFilter), Q.crossJoin(nested), Q.orderBy(t.v)
    )
    deepStrictEqual(yield* Pg.Executor.make().execute(query), [
      { id: 1, max: 3, filtered: 1, nested: 3 },
      { id: 2, max: 2, filtered: 2, nested: 3 },
      { id: 1, max: 3, filtered: 3, nested: 3 }
    ])
  })))))

test("PostgreSQL evaluates a parent maximum inside an independent child maximum", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_parent_max (id int, v int) on commit drop")
    yield* sql.unsafe("insert into qb_parent_max values (1, 2), (1, null), (2, 4)")
    const t = Table.make("qb_parent_max", { id: Column.int(), v: Column.int().pipe(Column.nullable) })
    const s = Table.alias(t, "s")
    const parent = Q.max(t.v).pipe(Aggregate.distinct)
    const child = Q.select({ v: Q.max(Q.coalesce(s.v, parent)) }).pipe(Q.from(s), Q.where(Q.eq(s.id, t.id)))
    const query = Q.select({ id: t.id, n: Q.scalar(child) }).pipe(Q.from(t), Q.groupBy(t.id), Q.orderBy(t.id))
    const db = Pg.Executor.make()
    deepStrictEqual(yield* db.execute(query), [{ id: 1, n: 2 }, { id: 2, n: 4 }])
    const local = Q.scalar(Q.select({ max: Q.max(s.v).pipe(Aggregate.distinct) }).pipe(Q.from(s)))
    const series = Pg.Query.generateSeries(1, Q.coalesce(local, 0))
    const counts = Q.select({ id: t.id, n: Q.count(series.value) }).pipe(
      Q.from(t), Q.crossJoin(series), Q.groupBy(t.id), Q.orderBy(t.id)
    )
    deepStrictEqual(yield* db.execute(counts), [{ id: 1, n: "8" }, { id: 2, n: "4" }])
  })))))
