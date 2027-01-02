import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Cast, Column, Json, Query, Selection, Table, Type } from "effect-qb"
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

test("lag and lead infer array default precision from the PostgreSQL argument", () =>
  withPostgresLock(() => runPostgres(Effect.gen(function*() {
    const db = Pg.Executor.make()
    const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
    for (const n of [16777217, 0.1] as const) {
      const value = Query.literal(n)
      const source = Query.select({ id: ids.id, value }).pipe(Query.from(ids), Query.with("numbers"))
      const spec = { orderBy: [{ value: source.id }] } as const
      const options = { spec, default: [n] } as const
      const inline = Pg.Function.arrayAgg(value)
      const projected = Pg.Function.arrayAgg(source.value)
      const real = Pg.Function.arrayAgg(Cast.to(value, Type.real()))
      const previous = Query.lag(inline, options)
      const next = Query.lead(inline, options)
      const query = Query.select({
        previous, next, storedPrevious: Pg.Jsonb.toJsonb(previous), storedNext: Pg.Jsonb.toJsonb(next),
        projectedPrevious: Query.lag(projected, options), projectedNext: Query.lead(projected, options),
        realPrevious: Query.lag(real, options), realNext: Query.lead(real, options)
      }).pipe(Query.from(source), Query.groupBy(source.id), Query.orderBy(source.id))
      const rows = yield* db.execute(query)
      const expected = {
        previous: [n], next: [n], storedPrevious: [n], storedNext: [n],
        projectedPrevious: [n], projectedNext: [n], realPrevious: [Math.fround(n)], realNext: [Math.fround(n)]
      }
      expect<unknown>(rows).toEqual([expected, expected])
      expect(rows.every(Schema.is(Query.resultSchema(query)))).toBe(true)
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

test("mapped CASE conditions and results share their outer aggregate scope", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    yield* seed
    const constant = Pg.Function.arrayAgg(Cast.to("1.23", Type.numeric()))
    const asc = Pg.Function.arrayAgg(samples.amount).pipe(order)
    const desc = Pg.Function.arrayAgg(samples.amount).pipe(Aggregate.orderBy(samples.id, "desc"))
    const values = Query.case().when(Query.gt(Query.count(samples.id), 0), constant).else(asc)
    const branch = Query.case().when(Query.eq(Query.count(1), 2), asc).else(desc)
    const fallback = Cast.to("{}", Pg.Type.array(Type.numeric()))
    const q = Query.select({
      values, branch,
      obj: Pg.Jsonb.buildObject({ values, branch, fallback: Query.coalesce(values, fallback) })
    }).pipe(Query.from(samples))
    const db = Pg.Executor.make()
    const rows = yield* db.execute(q)
    const expected = { values: ["1.23", "1.23"], branch: ["1.23", null] }
    expect<unknown>(rows).toEqual([{ ...expected, obj: { ...expected, fallback: expected.values } }])
    const labels = Pg.Function.arrayAgg(samples.label)
    const wrapped = Query.select({
      labels: Query.case().when(Query.eq(Query.count(1), 2), labels.pipe(order))
        .else(labels.pipe(Aggregate.filter(Query.eq(samples.id, 1)))),
      obj: Pg.Jsonb.buildObject({ numbers: Cast.to(values, Pg.Type.array(Type.numeric())) })
    }).pipe(Query.from(samples))
    expect<unknown>(yield* db.execute(wrapped)).toEqual([{ labels: ["[A]", "[A]"], obj: { numbers: expected.values } }])
    expect<unknown>(yield* db.execute(q.pipe(Query.where(Query.gt(samples.id, 10))))).toEqual([{
      values: null, branch: null, obj: { values: null, branch: null, fallback: [] }
    }])
    const distinct = Query.select({
      obj: Pg.Jsonb.buildObject({ values: constant.pipe(Aggregate.distinct) })
    }).pipe(Query.from(samples))
    expect<unknown>(yield* db.execute(distinct)).toEqual([{ obj: { values: ["1.23"] } }])
  })))))

test("JSON date literals follow the same timestamp conversion as native arrays", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const stamp = Query.literal(new Date("2026-01-03T04:05:06.123Z"))
    const query = Query.select({
      native: Pg.Function.arrayAgg(stamp), json: Pg.Function.jsonAgg(stamp), jsonb: Pg.Function.jsonbAgg(stamp),
      obj: Pg.Jsonb.buildObject({ stamp })
    })
    const db = Pg.Executor.make()
    yield* sql.unsafe("set local time zone 'UTC'")
    const expected = (date: string) => [{ native: [date], json: [date], jsonb: [date], obj: { stamp: date } }]
    expect<unknown>(yield* db.execute(query)).toEqual(expected("2026-01-03T04:05:06.123"))
    yield* sql.unsafe("set local time zone 'Asia/Kathmandu'")
    expect<unknown>(yield* db.execute(query)).toEqual(expected("2026-01-03T09:50:06.123"))
  })))))

test("window functions retain collection element codecs and nullable elements", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const groups = Table.make("qb_collection_windows", {
      bucket: Column.int(), id: Column.int(), n: Column.int().pipe(Column.nullable),
      payload: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
    })
    yield* sql.unsafe("create temporary table qb_collection_windows (bucket int, id int, n int, payload jsonb) on commit drop")
    yield* sql.unsafe(`insert into qb_collection_windows values
      (1, 1, null, '{"count":"4"}'), (1, 2, 5, '{"count":"6"}'), (2, 3, null, '{"count":"8"}')`)
    const byId = Aggregate.orderBy(groups.id)
    const numbers = Pg.Function.arrayAgg(groups.n).pipe(byId)
    const docs = Pg.Function.arrayAgg(groups.payload).pipe(byId)
    const spec = { orderBy: [{ value: groups.bucket }] } as const
    const first = Query.firstValue(docs, spec)
    const query = Query.select({
      first, last: Pg.Function.lastValue(docs, spec),
      previous: Query.lag(docs, { spec }), next: Query.lead(docs, { spec }),
      firstNumbers: Pg.Function.firstValue(numbers, spec), lastNumbers: Query.lastValue(numbers, spec),
      previousNumbers: Query.lag(numbers, { spec }), nextNumbers: Query.lead(numbers, { spec }),
      encoded: Pg.Jsonb.buildObject({ first })
    }).pipe(Query.from(groups), Query.groupBy(groups.bucket), Query.orderBy(groups.bucket))
    const rows = yield* Pg.Executor.make().execute(query)
    const a = [{ count: 4 }, { count: 6 }]
    const b = [{ count: 8 }]
    const encoded = { first: [{ count: "4" }, { count: "6" }] }
    const expected: readonly Query.ResultRow<typeof query>[] = [
      { first: a, last: a, previous: null, next: b, firstNumbers: [null, 5], lastNumbers: [null, 5],
        previousNumbers: null, nextNumbers: [null], encoded },
      { first: a, last: b, previous: a, next: null, firstNumbers: [null, 5], lastNumbers: [null],
        previousNumbers: [null, 5], nextNumbers: null, encoded }
    ]
    expect(rows).toEqual(expected)
    const valid = Schema.is(Query.resultSchema(query))
    expect(rows.every(valid)).toBe(true)
    expect(valid({ ...rows[0], next: [{ count: "8" }] })).toBe(false)
  })))))

test("whole-array JSON conversions keep encoded keys and nulls from outer joins", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const ids = Table.make("qb_array_ids", { id: Column.int() })
    const docs = Table.make("qb_array_docs", {
      id: Column.int(),
      data: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }).pipe(Schema.encodeKeys({ count: "price" })))
    })
    yield* sql.unsafe("create temporary table qb_array_ids (id int) on commit drop")
    yield* sql.unsafe("create temporary table qb_array_docs (id int, data jsonb) on commit drop")
    yield* sql.unsafe("insert into qb_array_ids values (1), (2)")
    yield* sql.unsafe(`insert into qb_array_docs values (1, '{"price":"6"}')`)
    const native = Pg.Function.arrayAgg(docs.data).pipe(Aggregate.orderBy(ids.id))
    const jsonb = Pg.Jsonb.toJsonb(native)
    const query = Query.select({
      native, jsonb, json: Json.toJson(native), first: jsonb[0]!, unmatched: jsonb[1]!
    }).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(docs.id, ids.id)))
    const rows = yield* Pg.Executor.make().execute(query)
    const stored = [{ price: "6" }, null]
    const expected: Query.ResultRow<typeof query> = {
      native: [{ count: 6 }, null], jsonb: stored, json: stored, first: stored[0]!, unmatched: null
    }
    expect(rows).toEqual([expected])
    const valid = Schema.is(Query.resultSchema(query))
    expect(valid(expected)).toBe(true)
    expect(valid({ ...expected, jsonb: expected.native })).toBe(false)
  })))))

test("CASE and optional groups narrow the current row, while WHERE narrows the entire window", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const parents = Table.make("qb_window_parents", { id: Column.int() })
    const docs = Table.make("qb_window_docs", { id: Column.int() })
    yield* sql.unsafe("create temporary table qb_window_parents (id int) on commit drop")
    yield* sql.unsafe("create temporary table qb_window_docs (id int) on commit drop")
    yield* sql.unsafe("insert into qb_window_parents values (1), (2)")
    yield* sql.unsafe("insert into qb_window_docs values (2)")
    const spec = { orderBy: [{ value: parents.id }] } as const
    const present = Query.isNotNull(docs.id)
    const lag = Query.lag(Pg.Jsonb.buildObject({ id: docs.id }), { spec })
    const query = Query.select({
      previous: Query.case().when(present, lag).else(null),
      first: Query.case().when(present, Query.firstValue(docs.id, spec)).else(-1),
      native: Query.case().when(present, Query.over(Pg.Function.arrayAgg(docs.id), spec)).else(null),
      json: Query.case().when(present, Query.over(Pg.Function.jsonbAgg(docs.id), spec)).else(null),
      nested: Query.case().when(present, Pg.Jsonb.buildObject({ current: docs.id, lag })).else(null),
      group: Selection.optional(docs.id, { current: docs.id, lag })
    }).pipe(Query.from(parents), Query.leftJoin(docs, Query.eq(parents.id, docs.id)), Query.orderBy(parents.id))
    const db = Pg.Executor.make()
    const rows = yield* db.execute(query)
    const group = { current: 2, lag: { id: null } }
    expect(rows).toEqual([
      { previous: null, first: -1, native: null, json: null, nested: null, group: null },
      { previous: { id: null }, first: null, native: [null, 2], json: [null, 2], nested: group, group }
    ])
    expect(rows.every(Schema.is(Query.resultSchema(query)))).toBe(true)
    const filtered = query.pipe(Query.where(present))
    expect(yield* db.execute(filtered)).toEqual([{
      previous: null, first: 2, native: [2], json: [2], nested: { current: 2, lag: null }, group: { current: 2, lag: null }
    }])
  })))))

test("WHERE narrows window rows without narrowing lag and lead defaults", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const data = Table.make("qb_window_defaults", { id: Column.int(), n: Column.int().pipe(Column.nullable) })
    yield* sql.unsafe("create temporary table qb_window_defaults (id int, n int) on commit drop")
    yield* sql.unsafe("insert into qb_window_defaults values (1, 7), (2, 8), (3, null)")
    const db = Pg.Executor.make()
    const spec = { orderBy: [{ value: data.id }] } as const
    const known = Query.isNotNull(data.n)
    const branch = Query.case().when(known, "yes").else("no")
    const plan = Query.select({
      previous: Query.lag(branch, { spec, default: "no" }),
      next: Query.lead(branch, { spec })
    }).pipe(Query.from(data), Query.where(known), Query.orderBy(data.id))
    const cases = yield* db.execute(plan)
    expect(cases).toEqual([{ previous: "no", next: "yes" }, { previous: "yes", next: null }])
    expect(cases.every(Schema.is(Query.resultSchema(plan)))).toBe(true)
    const numbers = Pg.Function.arrayAgg(data.n)
    const previous = Query.lag(numbers, { spec, default: [null] })
    const arrays = Query.select({
      previous, next: Query.lead(numbers, { spec, default: [null] }), stored: Pg.Jsonb.toJsonb(previous),
      empty: Query.lead(numbers, { spec, default: [] })
    }).pipe(Query.from(data), Query.where(known), Query.groupBy(data.id), Query.orderBy(data.id))
    const results = yield* db.execute(arrays)
    expect(results).toEqual([
      { previous: [null], next: [8], stored: [null], empty: [8] },
      { previous: [7], next: [null], stored: [7], empty: [] }
    ])
    const valid = Schema.is(Query.resultSchema(arrays))
    expect(results.every(valid)).toBe(true)
    expect(valid({ ...results[0], empty: [null] })).toBe(false)
  })))))

test("non-null window defaults keep nullable array elements narrowed when JSON keys are encoded", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const codec = Schema.Struct({ v: Schema.NumberFromString }).pipe(Schema.encodeKeys({ v: "n" }))
    const data = Table.make("qb_renamed_defaults", {
      id: Column.int(), doc: Pg.Column.jsonb(codec).pipe(Column.nullable)
    })
    yield* sql.unsafe("create temporary table qb_renamed_defaults (id int, doc jsonb) on commit drop")
    yield* sql.unsafe(`insert into qb_renamed_defaults values (1, '{"n":"7"}'), (2, null)`)
    const spec = { orderBy: [{ value: data.id }] } as const
    const docs = Pg.Function.arrayAgg(data.doc)
    const next = Query.lead(docs, { spec, default: [{ v: 11 }] })
    const query = Query.select({
      next, stored: Pg.Jsonb.toJsonb(next),
      empty: Pg.Jsonb.toJsonb(Query.lead(docs, { spec, default: [] })),
      nullable: Pg.Jsonb.toJsonb(Query.lag(docs, { spec, default: [null] }))
    }).pipe(Query.from(data), Query.where(Query.isNotNull(data.doc)), Query.groupBy(data.id))
    const [row] = yield* Pg.Executor.make().execute(query)
    expect(row).toEqual({ next: [{ v: 11 }], stored: [{ n: "11" }], empty: [], nullable: [null] })
    const valid = Schema.is(Query.resultSchema(query))
    expect(valid(row)).toBe(true)
    expect(valid({ ...row, stored: [null] })).toBe(false)
    expect(valid({ ...row, empty: [null] })).toBe(false)
  })))))

test("lag and lead encode array defaults before binding and applying JSON transport", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const codec = Schema.Struct({ count: Schema.NumberFromString }).pipe(Schema.encodeKeys({ count: "price" }))
    const data = Table.make("qb_array_defaults", {
      id: Column.int(), doc: Pg.Column.jsonb(codec), docs: Pg.Column.jsonb(codec).pipe(Pg.Column.array()),
      label: Column.text().pipe(Column.schema(Schema.NumberFromString)),
      amount: Column.number({ precision: 7, scale: 2 })
    })
    yield* sql.unsafe(`create temporary table qb_array_defaults (
      id int, doc jsonb, docs jsonb[], label text, amount numeric(7,2)
    ) on commit drop`)
    yield* sql.unsafe(`insert into qb_array_defaults values
      (1, '{"price":"6"}', array['{"price":"6"}'::jsonb], '3', 1.20),
      (2, '{"price":"8"}', array['{"price":"8"}'::jsonb], '7', 2.10)`)
    const db = Pg.Executor.make()
    const spec = { orderBy: [{ value: data.id }] } as const
    const docs = Pg.Function.arrayAgg(data.doc)
    const previous = Query.lag(docs, { spec, default: [{ count: 4 }] })
    const amounts = Pg.Function.arrayAgg(data.amount)
    const query = Query.select({
      previous, next: Query.lead(Pg.Function.arrayAgg(data.label), { spec, default: [9] }),
      encoded: Pg.Jsonb.toJsonb(previous),
      amounts: Pg.Jsonb.buildObject({ lag: Query.lag(amounts, { spec, default: [] }) })
    }).pipe(Query.from(data), Query.groupBy(data.id), Query.orderBy(data.id))
    const rows = yield* db.execute(query)
    const previousRows = [[{ count: 4 }], [{ count: 6 }]] as const
    expect<unknown>(rows).toEqual([
      { previous: previousRows[0], next: [7], encoded: [{ price: "4" }], amounts: { lag: [] } },
      { previous: previousRows[1], next: [9], encoded: [{ price: "6" }], amounts: { lag: ["1.2"] } }
    ])
    const stored: string | undefined = rows[0]?.encoded?.[0]?.price
    expect(stored).toBe("4")
    const direct = Query.select({
      previous: Query.lag(data.docs, { spec, default: [{ count: 4 }] })
    }).pipe(Query.from(data), Query.orderBy(data.id))
    expect(yield* db.execute(direct)).toEqual(previousRows.map(previous => ({ previous })))

    const filtered = docs.pipe(Aggregate.filter(Query.gt(data.id, 1)))
    const branch = Query.case().when(Query.eq(data.id, 1), docs).else(filtered)
    const composed = Query.select({
      previous: Query.lag(branch, { spec, default: [{ count: 4 }] }),
      next: Query.lead(Query.coalesce(filtered, docs), { spec, default: [{ count: 9 }] })
    }).pipe(Query.from(data), Query.groupBy(data.id), Query.orderBy(data.id))
    expect(yield* db.execute(composed)).toEqual([
      { previous: previousRows[0], next: [{ count: 8 }] },
      { previous: previousRows[1], next: [{ count: 9 }] }
    ])
  })))))

test("composed text codecs encode window defaults and retain stored strings inside JSON aggregates", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const items = Table.make("qb_composed_text", {
      id: Column.int(),
      value: Column.text().pipe(Column.schema(Schema.NumberFromString)),
      override: Column.text().pipe(Column.schema(Schema.NumberFromString), Column.nullable)
    })
    yield* sql.unsafe("create temporary table qb_composed_text (id int, value text, override text) on commit drop")
    yield* sql.unsafe("insert into qb_composed_text values (1, '2', null), (2, '3', '4')")
    const db = Pg.Executor.make()
    const coalesced = Query.coalesce(items.override, items.value)
    const branch = Query.case().when(Query.isNotNull(items.override), items.override).else(items.value)
    const byId = Aggregate.orderBy(items.id)
    const values = Query.select({
      native: Pg.Function.arrayAgg(coalesced).pipe(byId),
      json: Pg.Function.jsonAgg(branch).pipe(byId),
      jsonb: Pg.Function.jsonbAgg(coalesced).pipe(byId),
      keyed: Pg.Function.jsonbObjectAgg(items.id, branch)
    }).pipe(Query.from(items))
    const rows = yield* db.execute(values)
    const expected: Query.ResultRow<typeof values> = {
      native: [2, 4], json: ["2", "4"], jsonb: ["2", "4"], keyed: { 1: "2", 2: "4" }
    }
    expect(rows).toEqual([expected])
    const valid = Schema.is(Query.resultSchema(values))
    expect(valid(expected)).toBe(true)
    expect(valid({ ...expected, jsonb: expected.native })).toBe(false)
    const spec = { orderBy: [{ value: items.id }] } as const
    const offsets = Query.select({
      prev: Query.lag(coalesced, { spec, default: 42 }), next: Query.lead(branch, { spec, default: 83 })
    }).pipe(Query.from(items), Query.orderBy(items.id))
    expect(yield* db.execute(offsets)).toEqual([{ prev: 42, next: 4 }, { prev: 2, next: 83 }])
  })))))

test("conditional expressions share driver mappings across native arrays and window defaults", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const code = Column.text().pipe(Column.driverValueMapping({
      toDriver: value => "M" + String(value), fromDriver: value => String(value).slice(1)
    }))
    const items = Table.make("qb_mapped_codes", {
      id: Column.int(), code, override: code.pipe(Column.nullable)
    })
    yield* sql.unsafe("create temporary table qb_mapped_codes (id int, code text, override text) on commit drop")
    yield* sql.unsafe("insert into qb_mapped_codes values (1, 'Mnew', null), (2, 'Mused', 'Msold')")
    const db = Pg.Executor.make()
    const selected = Query.coalesce(items.override, items.code)
    const branch = Query.case().when(Query.isNotNull(items.override), items.override).else(items.code)
    const nullable = Query.case().when(Query.isNotNull(items.override), selected).else(null)
    const byId = Aggregate.orderBy(items.id)
    const codes = Pg.Function.arrayAgg(selected)
    const report = Query.select({
      direct: Pg.Function.arrayAgg(items.code).pipe(byId),
      conditional: Pg.Function.arrayAgg(branch).pipe(byId),
      fallback: codes.pipe(byId),
      stored: Pg.Function.jsonbAgg(selected).pipe(byId),
      optional: Pg.Function.arrayAgg(nullable).pipe(byId),
      optionalStored: Pg.Function.jsonAgg(Query.coalesce(null, nullable)).pipe(byId),
      joined: Pg.Function.stringAgg(nullable, ","),
      mixed: Pg.Function.arrayAgg(Query.coalesce(items.override, "raw")).pipe(byId)
    }).pipe(Query.from(items))
    expect(yield* db.execute(report)).toEqual([{
      direct: ["new", "used"], conditional: ["new", "sold"], fallback: ["new", "sold"],
      stored: ["Mnew", "Msold"], optional: [null, "sold"], optionalStored: [null, "Msold"],
      joined: "Msold", mixed: ["raw", "Msold"]
    }])
    const spec = { orderBy: [{ value: items.id }] } as const
    const offsets = Query.select({
      nullable,
      previous: Query.lag(selected, { spec, default: "init" }),
      next: Query.lead(branch, { spec, default: "end" })
    }).pipe(Query.from(items), Query.orderBy(items.id))
    expect(Pg.Renderer.make().render(offsets).params).toEqual([1, "Minit", 1, "Mend"])
    expect(yield* db.execute(offsets)).toEqual([
      { nullable: null, previous: "init", next: "sold" }, { nullable: "sold", previous: "new", next: "end" }
    ])
    const previous = Query.lag(codes, { spec, default: ["init"] })
    const grouped = Query.select({ previous, stored: Pg.Jsonb.toJsonb(previous) })
      .pipe(Query.from(items), Query.groupBy(items.id), Query.orderBy(items.id))
    expect(yield* db.execute(grouped)).toEqual([
      { previous: ["init"], stored: ["Minit"] }, { previous: ["new"], stored: ["Mnew"] }
    ])
  })))))

test("enum and domain arrays preserve element codecs, order and nulls at the driver boundary", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const types = Pg.Schema.make("pg_temp")
    const stage = types.enum("qb_stage", ["queued", "active"])
    const price = types.domain("qb_price", Column.number({ precision: 10, scale: 2 }))
    const products = Table.make("qb_products", {
      id: Column.int(), stage: stage.column(), price: price.column().pipe(Column.nullable)
    })
    yield* sql.unsafe("create type pg_temp.qb_stage as enum ('queued', 'active')")
    yield* sql.unsafe("create domain pg_temp.qb_price as numeric(10,2)")
    yield* sql.unsafe("create temporary table qb_products (id int, stage pg_temp.qb_stage, price pg_temp.qb_price) on commit drop")
    yield* sql.unsafe("insert into qb_products values (2, 'active', null), (1, 'queued', 2.28)")
    const byId = Aggregate.orderBy(products.id)
    const plan = Query.select({
      stages: Pg.Function.arrayAgg(products.stage).pipe(byId),
      prices: Pg.Function.arrayAgg(products.price).pipe(byId)
    }).pipe(Query.from(products))
    const [row] = yield* Pg.Executor.make().execute(plan)
    expect(row?.stages).toEqual(["queued", "active"])
    const prices: readonly (string | null)[] | null | undefined = row?.prices
    expect(prices).toEqual(["2.28", null])
  }))))

test("mixed array branches keep stored values and shared branches retain element mappings", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const colors = Table.make("qb_branch_colors", {
      id: Column.int(),
      mapped: Column.text().pipe(Column.driverValueMapping({
        toDriver: value => "M" + String(value), fromDriver: value => String(value).slice(1)
      })),
      plain: Column.text()
    })
    yield* sql.unsafe("create temporary table qb_branch_colors (id int, mapped text, plain text) on commit drop")
    yield* sql.unsafe("insert into qb_branch_colors values (1, 'Mgreen', 'blue')")
    const db = Pg.Executor.make()
    const mapped = Pg.Function.arrayAgg(colors.mapped)
    const plain = Pg.Function.arrayAgg(colors.plain)
    const absent = mapped.pipe(Aggregate.filter(Query.eq(colors.id, 0)))
    const selected = Query.case().when(Query.eq(Query.count(colors.id), 0), mapped).else(plain)
    const fallback = Query.coalesce(absent, plain)
    const same = Query.coalesce(absent, mapped)
    const plan = Query.select({
      selected, fallback, same, mapped, plain, stored: Pg.Jsonb.buildObject({ selected, same })
    }).pipe(Query.from(colors))
    const expected: Query.ResultRow<typeof plan> = {
      selected: ["blue"], fallback: ["blue"], same: ["green"], mapped: ["green"], plain: ["blue"],
      stored: { selected: ["blue"], same: ["Mgreen"] }
    }
    expect(yield* db.execute(plan)).toEqual([expected])

    // Set operands share the same SQL expression and type. Only the driver
    // representation of the application-facing field differs.
    const text = Pg.Type.driverValueMapping(Type.text(), {
      selectSql: sql => `('M' || ${sql})`, fromDriver: value => String(value).slice(1)
    })
    const first = Query.select({ codes: Pg.Function.arrayAgg(Cast.to(colors.mapped, text)) }).pipe(Query.from(colors))
    const second = Query.select({ codes: Pg.Function.arrayAgg(Cast.to(colors.mapped, Type.text())) }).pipe(Query.from(colors))
    const expectedCodes = [{ codes: ["Mgreen"] }, { codes: ["Mgreen"] }] as const
    for (const union of [Query.unionAll(first, second), Query.unionAll(first, first)]) {
      const cte = Query.with(union, "result")
      expect(yield* db.execute(union)).toEqual(expectedCodes)
      expect(yield* db.execute(Query.select({ codes: cte.codes }).pipe(Query.from(cte)))).toEqual(expectedCodes)
    }
    expect(yield* db.execute(Query.union(first, second))).toEqual([expectedCodes[0]!])
  })))))
