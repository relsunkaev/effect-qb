import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Cast, Column, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"

const samples = Table.make("qb_collection_transport", {
  id: Column.int(),
  big: Column.bigint().pipe(Column.nullable),
  amount: Column.number({ precision: 10, scale: 4 }).pipe(Column.nullable),
  stamp: Column.timestamp(),
  instant: Pg.Column.timestamptz(),
  offset: Pg.Column.timetz(),
  flag: Pg.Column.bit(),
  label: Column.text().pipe(Column.driverValueMapping({
    selectSql: sql => "upper(" + sql + ")",
    fromDriver: value => "[" + String(value) + "]"
  }))
})

const seed = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("set local time zone 'UTC'")
  yield* sql.unsafe(`create temporary table qb_collection_transport (
    id int, big bigint, amount numeric(10,4), stamp timestamp, instant timestamptz, "offset" timetz, flag bit, label text
  ) on commit drop`)
  yield* sql.unsafe(`insert into qb_collection_transport values
    (2, null, null, '2026-01-03 04:05:06', '2026-01-03 04:05:06+00', '15:00:00-02:30', B'0', 'A'),
    (1, 9007199254740993, 1.2300, '2026-01-02 03:04:05.456789', '2026-01-02 03:04:05.456789+00', '03:04:05+00', B'1', 'a')`)
})

const order = Aggregate.orderBy(samples.id)

test("PostgreSQL aggregates preserve literal precision and explicit real casts", () =>
  withPostgresLock(() => runPostgres(Effect.gen(function*() {
    const db = Pg.Executor.make()
    for (const n of [16777217, 0.1] as const) {
      const value = Query.literal(n)
      const one = Query.select({ value }).pipe(Query.with("singleton"))
      const query = Query.select({
        inline: Pg.Function.percentileCont(0.5, value),
        projected: Pg.Function.percentileCont(0.5, one.value),
        explicit: Pg.Function.percentileCont(0.5, Cast.to(value, Type.real())),
        inlineArray: Pg.Function.arrayAgg(value),
        projectedArray: Pg.Function.arrayAgg(one.value)
      }).pipe(Query.from(one))
      const rows = yield* db.execute(query)
      const exact: readonly (typeof n)[] | null = rows[0]!.inlineArray
      expect(exact).toEqual([n])
      expect(rows).toEqual([{
        inline: n, projected: n, explicit: Math.fround(n), inlineArray: [n], projectedArray: [n]
      }])
    }
  }))))

test("JSON aggregation uses canonical decimals and ISO temporal values", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    yield* seed
    const query = Query.select({
      timestamps: Pg.Function.jsonbAgg(samples.stamp).pipe(order),
      instants: Pg.Function.jsonAgg(samples.instant).pipe(order),
      offsets: Pg.Function.jsonObjectAgg(samples.id, samples.offset),
      amounts: Pg.Function.jsonbObjectAgg(samples.id, samples.amount)
    }).pipe(Query.from(samples))
    const rows = yield* Pg.Executor.make().execute(query)
    expect<unknown>(rows).toEqual([{
      timestamps: ["2026-01-02T03:04:05.456789", "2026-01-03T04:05:06"],
      instants: ["2026-01-02T03:04:05.456789+00:00", "2026-01-03T04:05:06+00:00"],
      offsets: { 1: "03:04:05+00:00", 2: "15:00:00-02:30" },
      amounts: { 1: "1.23", 2: null }
    }])
    expect(rows.every(Schema.is(Query.resultSchema(query)))).toBe(true)
  })))))

test("JSON constructors retain native array precision, NULLs, and ordering", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    yield* seed
    const db = Pg.Executor.make()
    const big = Pg.Function.arrayAgg(samples.big).pipe(order)
    const amount = Pg.Function.arrayAgg(samples.amount).pipe(order)
    const query = Query.select({
      obj: Pg.Jsonb.buildObject({ big, amount }),
      list: Pg.Jsonb.buildArray(big, amount),
      sorted: Pg.Jsonb.buildObject({
        big: Pg.Function.arrayAgg(samples.big).pipe(Aggregate.distinct, Aggregate.orderBy(samples.big))
      })
    }).pipe(Query.from(samples))
    const rows = yield* db.execute(query)
    const ids: readonly (string | null)[] | null = rows[0]!.obj.big
    expect(ids).toEqual(["9007199254740993", null])
    expect<unknown>(rows).toEqual([{
      obj: { big: ["9007199254740993", null], amount: ["1.23", null] },
      list: [["9007199254740993", null], ["1.23", null]],
      sorted: { big: ["9007199254740993", null] }
    }])
    expect(yield* db.execute(query.pipe(Query.where(Query.gt(samples.id, 10))))).toEqual([{
      obj: { big: null, amount: null }, list: [null, null], sorted: { big: null }
    }])
    const grouped = Query.select({ big, amount }).pipe(Query.from(samples), Query.with("native"))
    const wrapped = Query.select({
      obj: Pg.Jsonb.buildObject({ big: grouped.big, amount: grouped.amount })
    }).pipe(Query.from(grouped))
    expect<unknown>(yield* db.execute(wrapped)).toEqual([{
      obj: { big: ["9007199254740993", null], amount: ["1.23", null] }
    }])
  })))))

test("arrayAgg maps result elements without changing native ordering or deduplication", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    yield* seed
    const db = Pg.Executor.make({ valueMappings: { bit: { selectSql: sql => "(" + sql + ")::text" } } })
    const query = Query.select({
      flags: Pg.Function.arrayAgg(samples.flag).pipe(order),
      filtered: Pg.Function.arrayAgg(samples.flag).pipe(Aggregate.filter(Query.eq(samples.id, 2))),
      labels: Pg.Function.arrayAgg(samples.label).pipe(Aggregate.distinct, Aggregate.orderBy(samples.label)),
      stored: Pg.Jsonb.buildObject({ labels: Pg.Function.arrayAgg(samples.label).pipe(order) })
    }).pipe(Query.from(samples))
    const rows = yield* db.execute(query)
    const flags: readonly string[] | null = rows[0]!.flags
    expect(flags).toEqual(["1", "0"])
    expect(rows).toEqual([{
      flags: ["1", "0"], filtered: ["0"], labels: ["[A]", "[A]"], stored: { labels: ["a", "A"] }
    }])
    const windowed = Query.select({
      flags: Query.over(Pg.Function.arrayAgg(samples.flag), { orderBy: [{ value: samples.id }] })
    }).pipe(Query.from(samples), Query.orderBy(samples.id))
    expect(yield* db.execute(windowed)).toEqual([{ flags: ["1"] }, { flags: ["1", "0"] }])
    const grouped = Query.select({
      labels: Pg.Function.arrayAgg(samples.label).pipe(order)
    }).pipe(Query.from(samples), Query.with("native"))
    expect(yield* db.execute(Query.select({
      labels: grouped.labels,
      stored: Pg.Jsonb.buildObject({ labels: grouped.labels })
    }).pipe(Query.from(grouped)))).toEqual([{
      labels: ["[A]", "[A]"], stored: { labels: ["a", "A"] }
    }])
  })))))

test("mapping a constant DISTINCT array preserves the aggregate's input scope", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    yield* seed
    const db = Pg.Executor.make({ valueMappings: { text: { selectSql: sql => "(" + sql + ")::text" } } })
    const query = Query.select({
      values: Pg.Function.arrayAgg(Query.literal("one")).pipe(Aggregate.distinct)
    }).pipe(Query.from(samples))
    expect(yield* db.execute(query)).toEqual([{ values: ["one"] }])
    expect(yield* db.execute(query.pipe(Query.where(Query.gt(samples.id, 10))))).toEqual([{ values: null }])
  })))))

test("JSON casts bigint arrays without rounding or flattening PostgreSQL dimensions", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Pg.Executor.make()
    const t = Table.make("qb_collection_dimensions", {
      id: Column.int(), items: Column.bigint().pipe(Pg.Column.array({ nullableElements: true }), Column.nullable)
    })
    yield* sql.unsafe("create temporary table qb_collection_dimensions (id int, items bigint[]) on commit drop")
    yield* sql.unsafe(`insert into qb_collection_dimensions values
      (1, '{{9007199254740993,2},{3,null}}'), (2, '{}'), (3, null)`)
    const matrix = Cast.to("{{9007199254740993,2},{2,3}}", Pg.Type.array(Pg.Type.array(Pg.Type.int8())))
    const query = Query.select({ obj: Pg.Jsonb.buildObject({ matrix }) })
    const rows = yield* db.execute(query)
    const typed: readonly (readonly string[])[] = rows[0]!.obj.matrix
    expect<unknown>(typed).toEqual([["9007199254740993", "2"], ["2", "3"]])
    // PostgreSQL permits a matrix in a column declared bigint[]. Keep the
    // actual dimensions visible so the decoder can reject a mismatched rank.
    const rank = Query.select({ obj: Pg.Jsonb.buildObject({ items: t.items }) }).pipe(Query.from(t), Query.orderBy(t.id))
    const rendered = Pg.Renderer.make().render(rank)
    const raw = yield* sql.unsafe(rendered.sql, rendered.params)
    expect<unknown>(raw).toEqual([
      { obj: { items: [["9007199254740993", "2"], ["3", null]] } },
      { obj: { items: [] } }, { obj: { items: null } }
    ])
    expect((yield* Effect.flip(db.execute(rank)))._tag).toBe("RowDecodeError")
    const first = Pg.Function.firstValue(t.items, { orderBy: [{ value: t.id }] })
    const windowed = Query.select({ obj: Pg.Jsonb.buildObject({ first }) }).pipe(
      Query.from(t), Query.where(Query.gt(t.id, 1))
    )
    expect<unknown>(yield* db.execute(windowed)).toEqual([{ obj: { first: [] } }, { obj: { first: [] } }])
    const literal = Pg.Function.arrayAgg(Cast.to("9007199254740993", Pg.Type.int8())).pipe(Aggregate.distinct)
    const aggregate = Query.select({ obj: Pg.Jsonb.buildObject({ literal }) }).pipe(Query.from(t))
    expect<unknown>(yield* db.execute(aggregate)).toEqual([{ obj: { literal: ["9007199254740993"] } }])
  })))))

test("JSON constructors preserve bigint array domains", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const ids = Pg.Schema.make("pg_temp").domain("qb_transport_ids", Column.bigint().pipe(Pg.Column.array()))
    const t = Table.make("qb_collection_domains", { items: ids.column() })
    yield* sql.unsafe("create domain pg_temp.qb_transport_ids as bigint[]")
    yield* sql.unsafe("create temporary table qb_collection_domains (items pg_temp.qb_transport_ids) on commit drop")
    yield* sql.unsafe("insert into qb_collection_domains values ('{9007199254740993,2}')")
    const query = Query.select({ obj: Pg.Jsonb.buildObject({ items: t.items }) }).pipe(Query.from(t))
    expect<unknown>(yield* Pg.Executor.make().execute(query)).toEqual([{ obj: { items: ["9007199254740993", "2"] } }])
  })))))

test("multidimensional decimal and offset arrays keep canonical JSON leaves", () =>
  withPostgresLock(() => runPostgres(Effect.gen(function*() {
    const amounts = Cast.to("{{9007199254740993.2300,2.0},{-1.200,0.000}}", Pg.Type.array(Pg.Type.array(Type.numeric())))
    const offsets = Cast.to("{{03:04:05+00,15:00:00-02:30}}", Pg.Type.array(Pg.Type.array(Pg.Type.timetz())))
    const query = Query.select({ obj: Pg.Jsonb.buildObject({ amounts, offsets }) })
    expect<unknown>(yield* Pg.Executor.make().execute(query)).toEqual([{
      obj: {
        amounts: [["9007199254740993.23", "2"], ["-1.2", "0"]],
        offsets: [["03:04:05+00:00", "15:00:00-02:30"]]
      }
    }])
  }))))
