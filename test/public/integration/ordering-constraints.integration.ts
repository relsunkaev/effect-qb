import { deepStrictEqual } from "node:assert"
import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Column, Query as Q, Statement, Table, Type, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

const rows = Table.make("qb_ordering", {
  id: Column.int().pipe(Column.primaryKey), bucket: Column.int(), x: Column.int()
})
const create = "create temporary table qb_ordering (id int primary key, bucket int not null, x int not null)"
const insert = "insert into qb_ordering values (1, 1, 30), (2, 1, 20), (3, 2, 10)"
const alias = Q.column("group_no", Type.int())
const groups = Q.select({ group: Q.as(rows.bucket, "group_no") }).pipe(Q.from(rows))
const ids = Q.select({ id: rows.id }).pipe(Q.from(rows))

test("PostgreSQL resolves aliases in both DISTINCT modes and accepts a partial key prefix", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(create + " on commit drop")
    yield* sql.unsafe(insert)
    const db = Pg.Executor.make()
    const grouped = [{ group: 1 }, { group: 2 }]
    expect(yield* db.execute(groups.pipe(Q.distinct(), Q.orderBy(alias)))).toEqual(grouped)
    expect(yield* db.execute(groups.pipe(Pg.Query.distinctOn(rows.bucket), Q.orderBy(alias)))).toEqual(grouped)
    expect(yield* db.execute(groups.pipe(Pg.Query.distinctOn(alias), Q.orderBy(rows.bucket)))).toEqual(grouped)
    const bare = Q.column("x", Type.int())
    expect(yield* db.execute(ids.pipe(Pg.Query.distinctOn(rows.x), Q.orderBy(bare))))
      .toEqual([{ id: 3 }, { id: 2 }, { id: 1 }])
    const on = Pg.Query.distinctOn(rows.bucket, rows.x)
    expect(yield* db.execute(ids.pipe(on))).toHaveLength(3)
    expect(yield* db.execute(ids.pipe(on, Q.orderBy(rows.x)))).toEqual([{ id: 3 }, { id: 2 }, { id: 1 }])
    expect(yield* db.execute(ids.pipe(Q.orderBy(rows.x), on, Q.orderBy(rows.bucket), Q.orderBy(rows.id))))
      .toEqual([{ id: 3 }, { id: 2 }, { id: 1 }])
    const shifted = Q.select({ n: Q.add(rows.bucket, 1) }).pipe(Q.from(rows), Q.distinct(), Q.orderBy(Q.add(rows.bucket, 1)))
    expect(yield* db.execute(shifted)).toHaveLength(2)
    expect(yield* db.execute(ids.pipe(Q.orderBy(rows.id), Q.limit(Q.add(1, 1)), Q.offset(1))))
      .toEqual([{ id: 2 }, { id: 3 }])
    const empty = Q.select({}).pipe(Q.from(rows))
    expect(yield* db.execute(Q.select({ found: Q.exists(empty) }))).toEqual([{ found: true }])
  })))))

test("PostgreSQL infers complete composite key dependencies for aliased base rows", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_pairs (i int, j int, v int, primary key (i, j)) on commit drop")
    yield* sql.unsafe("insert into qb_pairs values (1, 1, 3), (1, 2, 4)")
    const table = Table.make("qb_pairs", { i: Column.int(), j: Column.int(), v: Column.int() }).pipe(
      Table.primaryKey(t => [t.i, t.j])
    )
    const pair = Table.alias(table, "p")
    const db = Pg.Executor.make()
    const plan = Q.select({ v: pair.v, n: Q.count(pair.i) }).pipe(
      Q.from(pair), Q.groupBy(pair.j, pair.i), Q.orderBy(pair.v)
    )
    deepStrictEqual(yield* db.execute(plan), [{ v: 3, n: "1" }, { v: 4, n: "1" }])
    const repeated = Q.select({ n: Q.count(1), key: Q.add(pair.i, 1) }).pipe(Q.from(pair), Q.groupBy(pair.i))
    deepStrictEqual((yield* db.execute(repeated)).map(row => row.n), ["2"])
    yield* sql.unsafe("alter table qb_pairs add unique (i, j) deferrable")
    const overlapping = table.pipe(Unique.make((t: typeof table) => [t.i, t.j] as const).pipe(Pg.Unique.deferrable))
    const alsoGrouped = Q.select({ v: overlapping.v }).pipe(
      Q.from(overlapping), Q.groupBy(overlapping.i, overlapping.j), Q.orderBy(overlapping.v)
    )
    expect(yield* db.execute(alsoGrouped)).toEqual([{ v: 3 }, { v: 4 }])
    const labels = Q.values([{ word: "Alice" }, { word: "Alice" }, { word: "Bob" }]).pipe(Q.as("labels"))
    const formatted = Q.select({
      lower: Pg.Function.lower(labels.word), original: Q.collate(labels.word, "C"), n: Q.count(1)
    }).pipe(Q.from(labels), Q.groupBy(labels.word), Q.orderBy(labels.word))
    deepStrictEqual(yield* db.execute(formatted), [
      { lower: "alice", original: "Alice", n: "2" }, { lower: "bob", original: "Bob", n: "1" }
    ])
  })))))

test("MySQL orders DISTINCT by selected inputs and binds single-table mutation limits", () =>
  runMysql(My.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(create)
    yield* sql.unsafe(insert)
    const db = My.Executor.make()
    expect(yield* db.execute(groups.pipe(Q.distinct(), Q.orderBy(alias)))).toEqual([{ group: 1 }, { group: 2 }])
    const sorted = groups.pipe(Q.distinct(), Q.orderBy(Q.add(rows.bucket, 1), "desc"))
    expect(yield* db.execute(sorted)).toEqual([{ group: 2 }, { group: 1 }])
    const update = Statement.make({ n: rows.id }, ({ n }) =>
      Q.update(rows, { x: 100 }).pipe(My.Query.orderBy(rows.id), My.Query.limit(n))
    )
    expect((yield* db.prepare(update).executeResult({ n: 1 })).affectedRows).toBe(1)
    expect(yield* db.execute(ids.pipe(Q.where(Q.eq(rows.x, 100))))).toEqual([{ id: 1 }])
    const remove = Q.delete(rows).pipe(My.Query.orderBy(rows.id, "desc"), My.Query.limit(1))
    expect((yield* db.executeResult(remove)).affectedRows).toBe(1)
    expect(yield* db.execute(ids.pipe(Q.orderBy(rows.id), Q.limit(1), Q.offset(1)))).toEqual([{ id: 2 }])
  }))))

test("SQLite permits unprojected DISTINCT ordering and negative page sentinels", () =>
  Effect.runPromise(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(create)
    yield* sql.unsafe(insert)
    const plan = ids.pipe(Q.distinct(), Q.orderBy(rows.x), Q.limit(-1), Q.offset(-1))
    expect(yield* Sq.Executor.make().execute(plan)).toEqual([{ id: 3 }, { id: 2 }, { id: 1 }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

const mappedTable = Table.make("qb_distinct_mapping", {
  id: Column.int(),
  label: Column.text().pipe(Column.driverValueMapping({ selectSql: sql => `upper(${sql})`, fromDriver: String }))
})
const mappingRows = "insert into qb_distinct_mapping values (1, 'red'), (2, 'Red'), (3, 'blue')"
const labels = Q.select({ label: mappedTable.label }).pipe(Q.from(mappedTable), Q.distinct(), Q.orderBy(mappedTable.label))

test("MySQL sorts the mapped DISTINCT output", () =>
  runMysql(My.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_distinct_mapping (id int, label text)")
    yield* sql.unsafe(mappingRows)
    expect(yield* My.Executor.make().execute(labels)).toEqual([{ label: "BLUE" }, { label: "RED" }])
  }))))

test("PostgreSQL sorts the mapped DISTINCT output and reuses slots for identical filtered aggregates", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_distinct_mapping (id int, label text) on commit drop")
    yield* sql.unsafe(mappingRows)
    const db = Pg.Executor.make()
    expect(yield* db.execute(labels)).toEqual([{ label: "BLUE" }, { label: "RED" }])

    const large = Aggregate.filter(Q.gt(mappedTable.id, 1))
    const n = Q.count(mappedTable.id).pipe(large, Aggregate.distinct)
    const equal = Q.count(mappedTable.id).pipe(Aggregate.distinct, Aggregate.filter(Q.gt(mappedTable.id, 1)))
    const ordered = Q.select({ n }).pipe(Q.from(mappedTable), Q.distinct(), Q.orderBy(equal))
    deepStrictEqual(yield* db.execute(ordered), [{ n: "2" }])
    const ids = Pg.Function.arrayAgg(mappedTable.id).pipe(large, Aggregate.orderBy(mappedTable.id, "desc"))
    const native = Q.select({ ids }).pipe(Q.from(mappedTable), Q.distinct(), Q.orderBy(ids))
    deepStrictEqual(yield* db.execute(native), [{ ids: [3, 2] }])
  })))))
