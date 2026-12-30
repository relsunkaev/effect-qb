import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import * as SqlClient from "effect/sql/SqlClient"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { Aggregate, Cast, Column, Json, Query, Table, Type } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Postgres from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const rows = Query.values([{ color: "red" }, { color: "rose" }]).pipe(Query.as("set_colors"))
const initial = Type.driverValueMapping(Type.text(), { selectSql: sql => `substr(${sql}, 1, 1)` })
const source = Query.select({ colorName: Cast.to(rows.color, initial) }).pipe(Query.from(rows))
const first = source.pipe(Query.orderBy(rows.color), Query.limit(1))
const last = source.pipe(Query.orderBy(rows.color, "desc"), Query.limit(1))
const union = Query.union(first, last)

test("a JSON deletion can target an item or a field of that item", async () => {
  const j = Postgres.Jsonb
  const item = j.buildObject({ label: "one", active: true })
  const firstItem = j.get(j.buildArray(item, item), j.index(0))
  for (const removeField of [true, false]) {
    const target = removeField ? [j.key("active")] as const : [] as const
    const query = Query.select({ edited: Postgres.Function.jsonbAgg(j.remove(firstItem, ...target)) })
    const expected: Query.ResultRow<typeof query> = {
      edited: removeField ? [{ label: "one" }] : [[{ label: "one", active: true }]]
    }
    expect(await runPostgres(Postgres.Executor.make().execute(query))).toEqual([expected])
  }
})
const difference = Query.except(union, last)

// Both source values map to "r". UNION must see two distinct inputs, and
// EXCEPT must remove just "rose" before applying the mapping once.
const expected = [{ colorName: "r" }] as const
test("PostgreSQL compares native values in nested set operations", async () => {
  const db = Postgres.Executor.make()
  expect(await runPostgres(db.execute(union))).toEqual([...expected, ...expected])
  expect(await runPostgres(db.execute(difference))).toEqual(expected)
})

test("MySQL compares native values in nested set operations", async () => {
  const db = Mysql.Executor.make()
  expect(await runMysql(db.execute(union))).toEqual([...expected, ...expected])
  expect(await runMysql(db.execute(difference))).toEqual(expected)
})

test("SQLite compares native values in nested set operations", async () => {
  const db = Sqlite.Executor.make()
  const layer = SqliteClient.layer({ filename: ":memory:", disableWAL: true })
  expect(await Effect.runPromise(db.execute(union).pipe(Effect.provide(layer)))).toEqual([...expected, ...expected])
  expect(await Effect.runPromise(db.execute(difference).pipe(Effect.provide(layer)))).toEqual(expected)
})

test("scalar subqueries inherit the common mapping of all contributing set operands", async () => {
  const colors = Query.values([{ code: "Mgreen" }]).pipe(Query.as("scalar_colors"))
  const mapped = Postgres.Type.driverValueMapping(Type.text(), {
    toDriver: value => "M" + String(value),
    fromDriver: value => String(value).slice(1)
  })
  const left = Cast.to(colors.code, mapped)
  const right = Cast.to(colors.code, Type.text())
  const a = Query.select({ code: left }).pipe(Query.from(colors))
  const b = Query.select({ code: right }).pipe(Query.from(colors))
  const native = Query.select({ codes: Postgres.Function.arrayAgg(left) }).pipe(Query.from(colors))
  const plain = Query.select({ codes: Postgres.Function.arrayAgg(right) }).pipe(Query.from(colors))
  const mixed = Query.union(a, b)
  const mixedArrays = Query.union(native, plain)
  const report = Query.select({
    code: Query.scalar(mixed),
    codes: Query.scalar(mixedArrays),
    shared: Query.scalar(Query.union(a, a)),
    sharedArrays: Query.scalar(Query.union(native, native)),
    nested: Query.scalar(Query.intersect(mixedArrays, native)),
    matches: Query.eq(Query.scalar(mixed), "Mgreen"),
    member: Query.inSubquery("Mgreen", mixed)
  })
  const decoded: Query.ResultRow<typeof report> = {
    code: "Mgreen", codes: ["Mgreen"], shared: "green", sharedArrays: ["green"], nested: ["Mgreen"],
    matches: true, member: true
  }
  const db = Postgres.Executor.make()
  expect(await runPostgres(db.execute(report))).toEqual([decoded])
  const derived = Query.with(mixedArrays, "derived_colors")
  expect(await runPostgres(db.execute(Query.select({ codes: derived.codes }).pipe(Query.from(derived)))))
    .toEqual([{ codes: decoded.codes }])
})

test("scalar comparisons encode literals through a shared set column codec", () => {
  const tagged = Schema.String.pipe(Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform(value => value.slice(4)),
    encode: SchemaGetter.transform(value => "tag:" + value)
  }))
  const readings = Table.make("readings", {
    value: Column.text().pipe(Column.schema(tagged))
  })
  const operand = Query.select({ value: readings.value }).pipe(Query.from(readings))
  const value = Query.scalar(Query.union(operand, operand))
  const statement = Postgres.Renderer.make().render(Query.select({ matches: Query.eq(value, "blue") }))
  expect(statement.params).toEqual(["tag:blue"])
})

test("VALUES and UNNEST use only mappings shared by all non-null items", async () => {
  const mapped = Postgres.Type.driverValueMapping(Type.text(), { fromDriver: value => String(value).slice(1) })
  const green = Cast.to(Query.literal("Mgreen"), mapped)
  const blue = Cast.to(Query.literal("blue"), Type.text())
  const mappedBlue = Cast.to(Query.literal("Mblue"), mapped)
  const input = [
    { id: 1, mixed: green, shared: green },
    { id: 2, mixed: blue, shared: mappedBlue }
  ] as const
  const values = Query.values<typeof input>(input).pipe(Query.as("colors"))
  const arrays = Query.unnest({
    id: [1, 2], mixed: [green, blue], shared: [green, mappedBlue]
  }, "arrays")
  const fromValues = Query.select({
    mixed: Postgres.Function.arrayAgg(values.mixed).pipe(Aggregate.orderBy(values.id)),
    shared: Postgres.Function.arrayAgg(values.shared).pipe(Aggregate.orderBy(values.id))
  }).pipe(Query.from(values))
  const fromArrays = Query.select({
    mixed: Postgres.Function.arrayAgg(arrays.mixed).pipe(Aggregate.orderBy(arrays.id)),
    shared: Postgres.Function.arrayAgg(arrays.shared).pipe(Aggregate.orderBy(arrays.id))
  }).pipe(Query.from(arrays))
  const expected = [{ mixed: ["Mgreen", "blue"], shared: ["green", "blue"] }] as const
  const db = Postgres.Executor.make()
  expect(await runPostgres(db.execute(fromValues))).toEqual(expected)
  expect(await runPostgres(db.execute(fromArrays))).toEqual(expected)
})

test("VALUES and UNNEST keep derived scalar codecs and stored JSON across subqueries", () =>
  runPostgres(Postgres.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const readings = Table.make("qb_derived_readings", {
      id: Column.int(), n: Column.text().pipe(Column.schema(Schema.NumberFromString))
    })
    yield* sql.unsafe("create temporary table qb_derived_readings (id int, n text) on commit drop")
    yield* sql.unsafe("insert into qb_derived_readings values (2, '2'), (1, '1')")
    const db = Postgres.Executor.make()
    const ids = Query.values([{ id: 1 }, { id: 2 }, { id: 3 }]).pipe(Query.as("ids"))
    const arm = Query.select({ numbers: Postgres.Function.arrayAgg(readings.n).pipe(Aggregate.orderBy(ids.id)) })
      .pipe(Query.from(ids), Query.leftJoin(readings, Query.eq(readings.id, ids.id)))
    const numbers = Query.scalar(Query.union(arm, arm))
    const source = Query.values([{ numbers }]).pipe(Query.as("derived_numbers"))
    const report = Query.select({
      direct: numbers, wrapped: source.numbers, stored: Postgres.Jsonb.toJsonb(source.numbers)
    }).pipe(Query.from(source))
    const expected: Query.ResultRow<typeof report> = {
      direct: [1, 2, null], wrapped: [1, 2, null], stored: ["1", "2", null]
    }
    expect(yield* db.execute(report)).toEqual([expected])

    const byId = { orderBy: [{ value: readings.id }] } as const
    const previous = Query.lag(numbers, { spec: byId, default: [3] })
    const offsets = Query.select({ previous, direct: numbers, stored: Postgres.Jsonb.toJsonb(previous) })
      .pipe(Query.from(readings), Query.orderBy(readings.id))
    const expectedOffsets: readonly Query.ResultRow<typeof offsets>[] = [
      { previous: [3], direct: [1, 2, null], stored: ["3"] },
      { previous: [1, 2, null], direct: [1, 2, null], stored: ["1", "2", null] }
    ]
    const offsetRows = yield* db.execute(offsets)
    expect(offsetRows).toEqual(expectedOffsets)
    const decoded: number | null | undefined = offsetRows[1]?.previous?.[2]
    const encoded: string | null | undefined = offsetRows[1]?.stored?.[2]
    expect(decoded).toBeNull()
    expect(encoded).toBeNull()

    const first = Query.scalar(Query.select({ n: Query.coalesce(readings.n, readings.n) })
      .pipe(Query.from(readings), Query.orderBy(readings.id), Query.limit(1)))
    const composed = Query.case().when(Query.isNotNull(first), first).else(first)
    const values = Query.values([{ n: first, composed }]).pipe(Query.as("first_values"))
    const arrays = Query.unnest({ n: [first], composed: [Query.coalesce(first, first)] }, "first_arrays")
    const fromValues = Query.select({
      direct: first, numbers: Postgres.Function.arrayAgg(values.n),
      composed: values.composed, stored: Postgres.Function.jsonbAgg(values.n)
    }).pipe(Query.from(values), Query.groupBy(values.composed))
    const fromArrays = Query.select({
      numbers: Postgres.Function.arrayAgg(arrays.n),
      composed: Postgres.Function.arrayAgg(arrays.composed), stored: Postgres.Function.jsonbAgg(arrays.composed)
    }).pipe(Query.from(arrays))
    expect(yield* db.execute(fromValues)).toEqual([{ direct: 1, numbers: [1], composed: 1, stored: ["1"] }])
    expect(yield* db.execute(fromArrays)).toEqual([{ numbers: [1], composed: [1], stored: ["1"] }])
  }))))

test("correlated collections resolve nullable elements in the SELECT owning the aggregate", () =>
  runPostgres(Postgres.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("outer_ids"))
    const docs = Table.make("qb_correlated_docs", {
      id: Column.int(),
      data: Postgres.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }).pipe(Schema.encodeKeys({ count: "price" })))
    })
    yield* sql.unsafe("create temporary table qb_correlated_docs (id int, data jsonb) on commit drop")
    yield* sql.unsafe(`insert into qb_correlated_docs values (1, '{"price":"3"}')`)
    const db = Postgres.Executor.make()
    const join = Query.leftJoin(docs, Query.eq(ids.id, docs.id))
    const native = Postgres.Function.arrayAgg(docs.data)
    const decoded = native.pipe(Aggregate.orderBy(ids.id))
    const stored = Postgres.Function.jsonbAgg(docs.data).pipe(Aggregate.orderBy(ids.id))
    const direct = Query.select({ decoded, stored }).pipe(Query.from(ids), join)
    const correlated = Query.select({
      decoded: Query.scalar(Query.select({ decoded })), stored: Query.scalar(Query.select({ stored }))
    }).pipe(Query.from(ids), join)
    const control = yield* db.execute(direct)
    expect(control).toEqual([{ decoded: [{ count: 3 }, null], stored: [{ price: "3" }, null] }])
    expect(control.every(Schema.is(Query.resultSchema(correlated)))).toBe(true)
    const narrowed = correlated.pipe(Query.where(Query.isNotNull(docs.id)))
    expect(yield* db.execute(narrowed)).toEqual([{ decoded: [{ count: 3 }], stored: [{ price: "3" }] }])
    expect(control.every(Schema.is(Query.resultSchema(narrowed)))).toBe(false)
    expect(yield* db.execute(correlated)).toEqual(control)

    // Referencing a local column in ORDER BY moves aggregation into the
    // subquery. Each outer row now contributes to a separate array.
    const local = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("local_order"))
    const mixed = Query.select({ docs: native.pipe(Aggregate.orderBy(local.id)) }).pipe(Query.from(local))
    const localWindow = Query.select({ docs: Query.over(native, { orderBy: [{ value: local.id }] }) })
      .pipe(Query.from(local), Query.where(Query.isNotNull(docs.id)), Query.orderBy(local.id), Query.limit(1))
    const perRow = Query.select({
      all: Query.scalar(mixed),
      converted: Postgres.Jsonb.toJsonb(Query.scalar(mixed)),
      present: Query.scalar(mixed.pipe(Query.where(Query.isNotNull(docs.id)))),
      windowed: Query.scalar(localWindow)
    }).pipe(Query.from(ids), join, Query.orderBy(ids.id))
    const twice = [{ count: 3 }, { count: 3 }]
    expect(yield* db.execute(perRow)).toEqual([
      { all: twice, converted: [{ price: "3" }, { price: "3" }], present: twice, windowed: [{ count: 3 }] },
      { all: [null, null], converted: [null, null], present: null, windowed: null }
    ])
    expect(Schema.is(Query.resultSchema(perRow))({
      all: [null], converted: [null], present: null, windowed: [null]
    })).toBe(false)

    const lateral = Query.select({
      decoded: native.pipe(Aggregate.orderBy(local.id)),
      details: { stored: Postgres.Function.jsonbAgg(docs.data).pipe(Aggregate.orderBy(local.id)) }
    }).pipe(Query.from(local), Query.lateral("by_document"))
    const report = Query.select({
      decoded: lateral.decoded, stored: lateral.details.stored, converted: Postgres.Jsonb.toJsonb(lateral.decoded)
    }).pipe(Query.from(ids), join, Query.crossJoin(lateral), Query.orderBy(ids.id))
    const encoded = [{ price: "3" }, { price: "3" }]
    const first = { decoded: twice, stored: encoded, converted: encoded }
    const expected: readonly Query.ResultRow<typeof report>[] = [
      first,
      { decoded: [null, null], stored: [null, null], converted: [null, null] }
    ]
    const matched = report.pipe(Query.where(Query.isNotNull(docs.id)))
    expect(yield* db.execute(report)).toEqual(expected)
    expect(expected.every(Schema.is(Query.resultSchema(report)))).toBe(true)
    expect(yield* db.execute(matched)).toEqual([first])
    expect(Schema.is(Query.resultSchema(matched))(expected[1])).toBe(false)

    // The unmatched row comes first for lag and last for lead. Both must
    // retain the input's nullable elements when reading a different row.
    const descending = { orderBy: [{ value: ids.id, direction: "desc" }] } as const
    const ascending = { orderBy: [{ value: ids.id }] } as const
    const previous = Query.lag(Query.as(lateral.decoded, "readings"), { spec: descending, default: [{ count: 7 }] })
    const windows = Query.select({
      previous: Postgres.Jsonb.toJsonb(previous),
      next: Query.lead(Query.scalar(mixed), { spec: ascending, default: [{ count: 8 }] }),
      first: Postgres.Function.firstValue(lateral.decoded, descending),
      last: Query.lastValue(lateral.details.stored, descending)
    }).pipe(Query.from(ids), join, Query.crossJoin(lateral), Query.orderBy(ids.id))
    const missing = [null, null]
    const results = yield* db.execute(windows)
    expect(results).toEqual([
      { previous: missing, next: missing, first: missing, last: encoded },
      { previous: [{ price: "7" }], next: [{ count: 8 }], first: missing, last: missing }
    ])
    expect(results.every(Schema.is(Query.resultSchema(windows)))).toBe(true)
    const filtered = windows.pipe(Query.where(Query.isNotNull(docs.id)))
    expect(yield* db.execute(filtered)).toEqual([
      { previous: [{ price: "7" }], next: [{ count: 8 }], first: twice, last: encoded }
    ])
    expect(Schema.is(Query.resultSchema(filtered))(results[0])).toBe(false)
  }))))

test("lateral references preserve outer nulls under strict functions, COALESCE and CASE", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 2 }]).pipe(Query.as("docs"))
  const local = Query.values([{ id: 1 }]).pipe(Query.as("local"))
  const lateral = Query.select({
    id: docs.id, samples: Postgres.Function.arrayAgg(docs.id).pipe(Aggregate.orderBy(local.id))
  }).pipe(Query.from(local), Query.lateral("observations"))
  const byId = Aggregate.orderBy(ids.id)
  const present = Query.isNotNull(lateral.id)
  const report = Query.select({
    direct: Postgres.Function.arrayAgg(lateral.id).pipe(byId),
    wrapped: Postgres.Function.arrayAgg(Query.abs(lateral.id)).pipe(byId),
    json: Postgres.Function.jsonbAgg(Query.coalesce(lateral.id, null)).pipe(byId),
    guarded: Postgres.Function.arrayAgg(Query.case().when(present, lateral.id).else(0)).pipe(byId),
    fromOuter: Postgres.Function.jsonbAgg(Query.case().when(Query.isNotNull(docs.id), Query.abs(lateral.id)).else(0)).pipe(byId)
  }).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)), Query.crossJoin(lateral))
  const db = Postgres.Executor.make()
  const results = await runPostgres(db.execute(report))
  expect(results).toEqual([{ direct: [null, 2], wrapped: [null, 2], json: [null, 2], guarded: [0, 2], fromOuter: [0, 2] }])
  expect(results.every(Schema.is(Query.resultSchema(report)))).toBe(true)
  const filtered = report.pipe(Query.where(present))
  expect(await runPostgres(db.execute(filtered))).toEqual([
    { direct: [2], wrapped: [2], json: [2], guarded: [2], fromOuter: [2] }
  ])
  expect(Schema.is(Query.resultSchema(filtered))(results[0])).toBe(false)
})

test("nested queries can shadow a table used by an earlier lateral projection", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 1 }]).pipe(Query.as("docs"))
  const shadow = Query.values([{ id: 9 }]).pipe(Query.as("docs"))
  const original = Query.select({
    entry: docs.id, obj: Postgres.Jsonb.buildObject({ id: docs.id })
  }).pipe(Query.lateral("original"))
  const nested = Query.select({
    entry: original.entry, obj: original.obj, local: shadow.id,
    guarded: Query.case().when(Query.isNotNull(shadow.id), Query.abs(original.entry)).else(0)
  }).pipe(Query.from(shadow), Query.lateral("nested"))
  const join = Query.leftJoin(docs, Query.eq(ids.id, docs.id))
  const byId = Aggregate.orderBy(ids.id)
  const report = Query.select({
    entries: Postgres.Function.arrayAgg(nested.entry).pipe(byId),
    objects: Postgres.Function.jsonbAgg(nested.obj).pipe(byId),
    locals: Postgres.Function.arrayAgg(nested.local).pipe(byId),
    guarded: Postgres.Function.arrayAgg(nested.guarded).pipe(byId)
  }).pipe(Query.from(ids), join, Query.crossJoin(original), Query.crossJoin(nested))
  const db = Postgres.Executor.make()
  const results = await runPostgres(db.execute(report))
  expect(results).toEqual([{
    entries: [1, null], objects: [{ id: 1 }, { id: null }], locals: [9, 9], guarded: [1, null]
  }])
  expect(results.every(Schema.is(Query.resultSchema(report)))).toBe(true)
  const filtered = report.pipe(Query.where(Query.isNotNull(docs.id)))
  expect(await runPostgres(db.execute(filtered))).toEqual([{
    entries: [1], objects: [{ id: 1 }], locals: [9], guarded: [1]
  }])
  expect(Schema.is(Query.resultSchema(filtered))(results[0])).toBe(false)

  // ORDER BY binds the aggregates to the inner SELECT, which reuses docs.
  const byLocal = Aggregate.orderBy(docs.id)
  const scalars = Query.select({
    native: Query.scalar(Query.select({ v: Postgres.Function.arrayAgg(original.entry).pipe(byLocal) }).pipe(Query.from(docs))),
    json: Query.scalar(Query.select({ v: Postgres.Function.jsonbAgg(original.entry).pipe(byLocal) }).pipe(Query.from(docs)))
  }).pipe(Query.from(ids), join, Query.crossJoin(original), Query.orderBy(ids.id))
  expect(await runPostgres(db.execute(scalars))).toEqual([
    { native: [1], json: [1] }, { native: [null], json: [null] }
  ])

  // A filter with no shadowing still refines the captured column.
  const present = Query.select({ entry: original.entry }).pipe(
    Query.where(Query.isNotNull(docs.id)), Query.lateral("present")
  )
  const narrowed = Query.select({ entry: present.entry }).pipe(
    Query.from(ids), join, Query.crossJoin(original), Query.crossJoin(present)
  )
  expect(await runPostgres(db.execute(narrowed))).toEqual([{ entry: 1 }])
  expect(Schema.is(Query.resultSchema(narrowed))({ entry: null })).toBe(false)
})

test("an inner alias inherits neither the outer join condition nor its WHERE facts", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 1 }]).pipe(Query.as("docs"))
  const local = Query.values([{ id: 9 }]).pipe(Query.as("local"))
  const shadow = Query.values([{ id: 10 }]).pipe(Query.as("ids"))
  const outerJoin = Query.leftJoin(docs, Query.eq(ids.id, docs.id))
  const innerJoin = Query.leftJoin(shadow, Query.eq(local.id, shadow.id))
  const original = Query.select({
    entry: docs.id, obj: Postgres.Jsonb.buildObject({ id: docs.id })
  }).pipe(Query.lateral("original"))
  const present = Query.where(Query.isNotNull(docs.id))
  const nested = Query.select({
    entry: original.entry, obj: original.obj, missing: shadow.id,
    localObj: Postgres.Jsonb.buildObject({ id: shadow.id })
  }).pipe(Query.from(local), innerJoin, present, Query.lateral("nested"))
  const report = Query.select({
    entries: Postgres.Function.arrayAgg(nested.entry),
    objects: Postgres.Function.jsonbAgg(nested.obj),
    missing: Postgres.Function.arrayAgg(nested.missing),
    local: Postgres.Function.jsonbAgg(nested.localObj)
  }).pipe(Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(nested))
  const db = Postgres.Executor.make()
  const [row] = await runPostgres(db.execute(report))
  expect(row).toEqual({ entries: [1], objects: [{ id: 1 }], missing: [null], local: [{ id: null }] })
  const valid = Schema.is(Query.resultSchema(report))
  expect(valid({ ...row, entries: [null] })).toBe(false)
  expect(valid({ ...row, objects: [{ id: null }] })).toBe(false)

  const inside = Query.select({ v: Postgres.Function.arrayAgg(shadow.id) })
    .pipe(Query.from(local), innerJoin, present)
  const scalars = Query.select({ v: Query.scalar(inside) })
    .pipe(Query.from(ids), outerJoin, Query.orderBy(ids.id))
  expect(await runPostgres(db.execute(scalars))).toEqual([{ v: [null] }, { v: null }])

  // The same distinction applies when both predicates come from the outer query.
  const captured = Query.select({ entry: original.entry, missing: shadow.id })
    .pipe(Query.from(local), innerJoin, Query.lateral("captured"))
  const outside = Query.select({ entry: captured.entry, missing: captured.missing }).pipe(
    Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(captured),
    Query.where(Query.and(Query.isNotNull(docs.id), Query.not(Query.isNull(ids.id))))
  )
  expect(await runPostgres(db.execute(outside))).toEqual([{ entry: 1, missing: null }])
  expect(Schema.is(Query.resultSchema(outside))({ entry: null, missing: null })).toBe(false)
})

test("a nullable column inherited by a lateral join cannot prove its entire row absent", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 2 }]).pipe(Query.as("docs"))
  const left = Query.leftJoin(docs, Query.eq(ids.id, docs.id))
  const prev = Query.select({
    entry: docs.id, marker: ids.id, obj: Postgres.Jsonb.buildObject({ id: docs.id }),
    nested: { wrapped: Query.abs(docs.id) }
  }).pipe(Query.lateral("prev"))
  const join = Query.leftJoin(prev, Query.eq(prev.marker, ids.id))
  const missing = Query.where(Query.isNull(prev.entry))
  const selection = { marker: prev.marker, obj: prev.obj }
  const single = Query.select(selection).pipe(Query.from(ids), left, join, missing)
  const grouped = Query.select({
    markers: Postgres.Function.arrayAgg(prev.marker), objects: Postgres.Function.jsonbAgg(prev.obj)
  }).pipe(Query.from(ids), left, join, missing)
  const db = Postgres.Executor.make()
  const row = { marker: 1, obj: { id: null } } as const
  const group = { markers: [1], objects: [row.obj] } as const
  expect(await runPostgres(db.execute(single))).toEqual([row])
  expect(await runPostgres(db.execute(grouped))).toEqual([group])
  expect(Schema.is(Query.resultSchema(single))(row)).toBe(true)
  expect(Schema.is(Query.resultSchema(grouped))(group)).toBe(true)
  const wrapped = Query.select(selection).pipe(
    Query.from(ids), left, join, Query.where(Query.isNull(prev.nested.wrapped))
  )
  expect(await runPostgres(db.execute(wrapped))).toEqual([row])

  // marker is inherited from a required source. Its absence is conclusive
  // even if the ON condition itself says nothing about the lateral columns.
  const absent = Query.select(selection).pipe(
    Query.from(ids), left, Query.leftJoin(prev, Query.eq(ids.id, 1)), Query.where(Query.isNull(prev.marker))
  )
  expect(await runPostgres(db.execute(absent))).toEqual([{ marker: null, obj: null }])
  expect(Schema.is(Query.resultSchema(absent))({ marker: null, obj: row.obj })).toBe(false)
  const earlyAbsent = Query.select(selection).pipe(
    Query.from(ids), left, Query.where(Query.isNull(prev.marker)), Query.leftJoin(prev, Query.eq(ids.id, 1))
  )
  expect(await runPostgres(db.execute(earlyAbsent))).toEqual([{ marker: null, obj: null }])
  expect(Schema.is(Query.resultSchema(earlyAbsent))({ marker: null, obj: row.obj })).toBe(false)
})

test("a JSON field keeps a stored null across lateral projections and type inspection", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 1 }]).pipe(Query.as("docs"))
  const first = Query.select({ obj: Postgres.Jsonb.buildObject({ id: docs.id }) }).pipe(Query.lateral("first"))
  const field = first.obj.id
  const second = Query.select({ entry: field }).pipe(Query.lateral("second"))
  const third = Query.select({ entry: second.entry }).pipe(Query.lateral("third"))
  const byId = Aggregate.orderBy(ids.id)
  const report = Query.select({
    direct: Postgres.Function.arrayAgg(field).pipe(byId),
    projected: Postgres.Function.arrayAgg(second.entry).pipe(byId),
    stored: Postgres.Function.jsonbAgg(third.entry).pipe(byId),
    labels: Postgres.Function.arrayAgg(Postgres.Jsonb.typeOf(field)).pipe(byId),
    inspected: Postgres.Function.jsonbAgg(Postgres.Jsonb.typeOf(second.entry)).pipe(byId),
    coalesced: Postgres.Function.jsonbAgg(Query.coalesce(second.entry, Postgres.Jsonb.toJsonb(3))).pipe(byId)
  }).pipe(
    Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)),
    Query.crossJoin(first), Query.crossJoin(second), Query.crossJoin(third)
  )
  const db = Postgres.Executor.make()
  const [row] = await runPostgres(db.execute(report))
  expect(row).toEqual({
    direct: [1, null], projected: [1, null], stored: [1, null], labels: ["number", "null"],
    inspected: ["number", "null"], coalesced: [1, null]
  })
  expect(Schema.is(Query.resultSchema(report))(row)).toBe(true)
  const known = report.pipe(Query.where(Query.isNotNull(docs.id)))
  expect(await runPostgres(db.execute(known))).toEqual([{
    direct: [1], projected: [1], stored: [1], labels: ["number"], inspected: ["number"], coalesced: [1]
  }])
})

test("CASE, COALESCE and derived projections retain JSON null after a left join", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 2 }]).pipe(Query.as("docs"))
  const join = Query.leftJoin(docs, Query.eq(ids.id, docs.id))
  const j = Postgres.Jsonb
  const first = Query.select({ obj: j.buildObject({ id: docs.id }) }).pipe(Query.lateral("first"))
  const field = first.obj.id
  const fallback = Query.coalesce(field, j.toJsonb(3))
  const branch = Query.case().when(Query.eq(ids.id, 1), field).else(j.toJsonb(3))
  const second = Query.select({ fallback, branch }).pipe(Query.lateral("second"))
  const agg = Postgres.Function.jsonbAgg
  const byId = Aggregate.orderBy(ids.id)
  const report = Query.select({
    fallback: agg(j.typeOf(fallback)).pipe(byId), branch: agg(j.typeOf(branch)).pipe(byId),
    projected: agg(j.typeOf(second.branch)).pipe(byId), entries: agg(second.fallback).pipe(byId),
    nested: agg(Query.coalesce(branch, j.toJsonb(4))).pipe(byId)
  }).pipe(Query.from(ids), join, Query.crossJoin(first), Query.crossJoin(second))
  const db = Postgres.Executor.make()
  const labels = ["null", "number"] as const
  expect(await runPostgres(db.execute(report))).toEqual([{
    fallback: labels, branch: labels, projected: labels, entries: [null, 2], nested: [null, 3]
  }])

  const item = j.get(j.buildObject({ id: docs.id }), j.key("id"))
  const source = Query.select({
    id: ids.id, item, fallback: Query.coalesce(item, j.toJsonb(3)),
    branch: Query.case().when(Query.eq(ids.id, 1), item).else(j.toJsonb(3)),
    scalar: Query.scalar(Query.select({ value: item }))
  }).pipe(Query.from(ids), join, Query.with("items"))
  const order = Aggregate.orderBy(source.id)
  const stored = Query.select({
    direct: agg(source.item).pipe(order), labels: agg(j.typeOf(source.item)).pipe(order),
    fallback: agg(Query.coalesce(source.fallback, j.toJsonb(4))).pipe(order),
    branch: agg(j.typeOf(source.branch)).pipe(order), scalar: agg(Query.coalesce(source.scalar, j.toJsonb(4))).pipe(order)
  }).pipe(Query.from(source), Query.where(Query.isNotNull(source.item)))
  expect(await runPostgres(db.execute(stored))).toEqual([{
    direct: [null, 2], labels, fallback: [null, 2], branch: labels, scalar: [null, 2]
  }])
})

test("set operands retain their own join scope for stored JSON null and SQL NULL", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 2 }]).pipe(Query.as("docs"))
  const j = Postgres.Jsonb
  const agg = Postgres.Function.jsonbAgg
  const join = Query.leftJoin(docs, Query.eq(ids.id, docs.id))
  const item = j.get(j.buildObject({ id: docs.id }), j.key("id"))
  const base = Query.select({ id: ids.id, item, sql: j.toJsonb(docs.id) }).pipe(Query.from(ids), join)
  const arms = Query.unionAll(base.pipe(Query.where(Query.isNotNull(docs.id))), base.pipe(Query.where(Query.isNull(docs.id))))
  const union = arms.pipe(Query.with("items"))
  const order = Aggregate.orderBy(union.id)
  const report = Query.select({
    stored: agg(union.item).pipe(order), types: agg(j.typeOf(union.item)).pipe(order),
    fallback: agg(Query.coalesce(union.item, j.toJsonb(4))).pipe(order),
    sqlTypes: agg(j.typeOf(union.sql)).pipe(order),
    sqlFallback: agg(Query.coalesce(union.sql, j.toJsonb(4))).pipe(order)
  }).pipe(Query.from(union))
  const db = Postgres.Executor.make()
  expect(await runPostgres(db.execute(report))).toEqual([{
    stored: [null, 2], types: ["null", "number"], fallback: [null, 2],
    sqlTypes: [null, "number"], sqlFallback: [4, 2]
  }])
  const nested = Query.unionAll(arms, base).pipe(Query.as("nested"))
  const repeated = Query.select({ items: agg(nested.item).pipe(Aggregate.orderBy(nested.id)) }).pipe(Query.from(nested))
  expect(await runPostgres(db.execute(repeated))).toEqual([{ items: [null, null, 2, 2] }])
  const onlyMissing = Query.select({ item }).pipe(Query.from(ids), join, Query.where(Query.eq(ids.id, 1)))
  const scalar = Query.coalesce(Query.scalar(Query.union(onlyMissing, onlyMissing)), j.toJsonb(4))
  const single = Query.select({ items: agg(scalar), labels: agg(j.typeOf(scalar)) })
  expect(await runPostgres(db.execute(single))).toEqual([{ items: [null], labels: ["null"] }])
})

test("JSON array builders retain element types when inspecting a joined value", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 2 }]).pipe(Query.as("docs"))
  const j = Postgres.Jsonb
  const field = j.get(j.buildArray(docs.id), j.index(0))
  const branch = Query.case().when(Query.eq(ids.id, 1), field).else(field)
  const byId = Aggregate.orderBy(ids.id)
  const report = Query.select({
    direct: Postgres.Function.jsonbAgg(j.typeOf(field)).pipe(byId),
    branch: Postgres.Function.jsonbAgg(j.typeOf(branch)).pipe(byId),
    first: Postgres.Function.jsonbAgg(j.typeOf(j.get(j.buildArray(docs.id, ids.id), j.index(0)))).pipe(byId)
  }).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)))
  const labels = ["null", "number"] as const
  expect(await runPostgres(Postgres.Executor.make().execute(report))).toEqual([{ direct: labels, branch: labels, first: labels }])
})

test("dynamic JSON tuple indexes read and edit the requested position", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const j = Postgres.Jsonb
  const tuple = j.buildArray(ids.id, "ok")
  const index: number = 1
  const target = j.index(index)
  const field = j.get(tuple, target)
  const oneOf = (i: 0 | -1 | 8) => j.get(tuple, j.index(i))
  const query = Query.select({
    values: Postgres.Function.jsonbAgg(field),
    labels: Postgres.Function.jsonbAgg(j.typeOf(field)),
    last: Postgres.Function.jsonbAgg(oneOf(-1)), missing: Postgres.Function.jsonbAgg(oneOf(8)),
    changed: Postgres.Function.jsonbAgg(j.set(tuple, target, true)).pipe(Aggregate.orderBy(ids.id)),
    inserted: Postgres.Function.jsonbAgg(j.insert(tuple, target, true)).pipe(Aggregate.orderBy(ids.id)),
    removed: Postgres.Function.jsonbAgg(j.remove(tuple, target)).pipe(Aggregate.orderBy(ids.id))
  }).pipe(Query.from(ids))
  const [row] = await runPostgres(Postgres.Executor.make().execute(query))
  expect(row).toEqual({
    values: ["ok", "ok"], labels: ["string", "string"], last: ["ok", "ok"], missing: [null, null],
    changed: [[1, true], [2, true]], inserted: [[1, true, "ok"], [2, true, "ok"]], removed: [[1], [2]]
  })
  expect(Schema.is(Query.resultSchema(query))(row)).toBe(true)
})

test("branded JSON indexes preserve numeric positions and valid union paths", async () => {
  const ids = Query.values([{ id: 1 }]).pipe(Query.as("ids"))
  const j = Postgres.Jsonb
  const tuple = j.buildArray(ids.id, "ok")
  const target = j.index(Schema.Int.pipe(Schema.brand("Position"), Schema.brand("Index")).make(1))
  const second = Schema.Literal(1).pipe(Schema.brand("Second"), Schema.brand("Index")).make(1)
  const objects = j.buildArray(j.buildObject({ a: ids.id }), j.buildObject({ a: "ok" }))
  const read = (i: 0 | 1) => objects.pipe(j.get(j.focus().index(i).key("a")))
  const path = j.focus().index(second).key("a")
  const query = Query.select({
    values: Postgres.Function.jsonbAgg(j.get(tuple, target)),
    changed: Postgres.Function.jsonbAgg(j.set(tuple, target, true)),
    inserted: Postgres.Function.jsonbAgg(j.insert(tuple, target, true)),
    removed: Postgres.Function.jsonbAgg(j.remove(tuple, target)),
    left: Postgres.Function.jsonbAgg(read(0)), right: Postgres.Function.jsonbAgg(read(1)),
    segments: Postgres.Function.jsonbAgg(objects.pipe(j.index(second), j.key("a"))),
    portable: Postgres.Function.jsonbAgg(objects.pipe(Json.get(path))),
    deleted: Postgres.Function.jsonbAgg(objects.pipe(j.remove(path))),
    narrowed: Postgres.Function.jsonbAgg(j.get(
      j.buildArray("ok", j.buildObject({ a: ids.id })), j.focus().index(second).key("a")
    ))
  }).pipe(Query.from(ids))
  const expected: Query.ResultRow<typeof query> = {
    values: ["ok"], changed: [[1, true]], inserted: [[1, true, "ok"]], removed: [[1]],
    left: [1], right: ["ok"], narrowed: [1],
    segments: ["ok"], portable: ["ok"], deleted: [[{ a: 1 }, {}]]
  }
  const [row] = await runPostgres(Postgres.Executor.make().execute(query))
  expect(row).toEqual(expected)
  expect(Schema.is(Query.resultSchema(query))(row)).toBe(true)
})

test("JSON operations preserve SQL NULL from the outer side of a lateral projection", () =>
  runPostgres(Postgres.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_lateral_json(id int, data jsonb, items jsonb, maybe jsonb) on commit drop")
    yield* sql.unsafe(`insert into qb_lateral_json values (1, '{"v":1}', '[1]', 'null')`)
    const docs = Table.make("qb_lateral_json", {
      id: Column.int(), data: Postgres.Column.jsonb(Schema.Struct({ v: Schema.Number })),
      items: Postgres.Column.jsonb(Schema.Array(Schema.Number)), maybe: Postgres.Column.jsonb(Schema.NullOr(Schema.Number))
    })
    const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
    const local = Query.values([{ id: 1 }]).pipe(Query.as("local"))
    const lateral = Query.select({
      id: docs.id, data: docs.data, items: docs.items, maybe: docs.maybe
    }).pipe(Query.from(local), Query.lateral("l"))
    const join = Query.leftJoin(docs, Query.eq(docs.id, ids.id))
    const j = Postgres.Jsonb
    const selection = {
      edited: j.set(lateral.data, j.key("v"), 42), removed: j.remove(lateral.data, j.key("v")),
      stripped: j.stripNulls(lateral.data), kind: j.typeOf(lateral.data),
      length: j.length(lateral.items), keys: j.keys(lateral.data)
    }
    const direct = Query.select(selection).pipe(Query.from(ids), join, Query.crossJoin(lateral), Query.orderBy(ids.id))
    const db = Postgres.Executor.make()
    const rows = yield* db.execute(direct)
    expect(rows).toEqual([
      { edited: { v: 42 }, removed: {}, stripped: { v: 1 }, kind: "object", length: 1, keys: ["v"] },
      { edited: null, removed: null, stripped: null, kind: null, length: null, keys: null }
    ])
    expect(rows.every(Schema.is(Query.resultSchema(direct)))).toBe(true)
    const byId = Aggregate.orderBy(ids.id)
    const aggregated = Query.select({
      edited: Postgres.Function.jsonbAgg(selection.edited).pipe(byId),
      lengths: Postgres.Function.arrayAgg(selection.length).pipe(byId)
    }).pipe(Query.from(ids), join, Query.crossJoin(lateral))
    expect(yield* db.execute(aggregated)).toEqual([{ edited: [{ v: 42 }, null], lengths: [1, null] }])
    expect(yield* db.execute(aggregated.pipe(Query.where(Query.isNotNull(docs.id))))).toEqual([
      { edited: [{ v: 42 }], lengths: [1] }
    ])

    const base = j.buildObject({ v: ids.id })
    const replacements = {
      scalar: j.set(base, j.key("v"), lateral.id),
      document: j.set(base, j.key("v"), lateral.data),
      inserted: j.insert(base, j.key("d"), lateral.data),
      maybe: j.set(base, j.key("v"), lateral.maybe),
      literal: j.set(base, j.key("v"), null)
    }
    const edited = Query.select(replacements).pipe(Query.from(ids), join, Query.crossJoin(lateral), Query.orderBy(ids.id))
    const changes = yield* db.execute(edited)
    expect(changes).toEqual([
      { scalar: { v: 1 }, document: { v: { v: 1 } }, inserted: { v: 1, d: { v: 1 } }, maybe: { v: null }, literal: { v: null } },
      { scalar: null, document: null, inserted: null, maybe: null, literal: { v: null } }
    ])
    expect(changes.every(Schema.is(Query.resultSchema(edited)))).toBe(true)
    expect(Schema.is(Query.resultSchema(edited))({ ...changes[1], literal: null })).toBe(false)
    const collected = Query.select({
      documents: Postgres.Function.jsonbAgg(replacements.document).pipe(byId),
      inserted: Postgres.Function.jsonbAgg(replacements.inserted).pipe(byId)
    }).pipe(Query.from(ids), join, Query.crossJoin(lateral))
    expect(yield* db.execute(collected)).toEqual([{
      documents: [{ v: { v: 1 } }, null], inserted: [{ v: 1, d: { v: 1 } }, null]
    }])
  }))))

test("JSON type inspection distinguishes a missing lateral input from a converted JSON null", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 1 }]).pipe(Query.as("docs"))
  const local = Query.values([{ id: 1 }]).pipe(Query.as("local"))
  const lateral = Query.select({ id: docs.id }).pipe(Query.from(local), Query.lateral("l"))
  const from = Query.from(ids)
  const join = Query.leftJoin(docs, Query.eq(docs.id, ids.id))
  const cross = Query.crossJoin(lateral)
  const j = Postgres.Jsonb
  const kind = j.typeOf(j.toJsonb(lateral.id))
  const direct = Query.select({
    kind, portable: Json.typeOf(Json.toJson(lateral.id)),
    sqlNull: j.typeOf(j.toJsonb(null)), jsonNull: j.typeOf(j.toJsonb(Query.literal(null)))
  }).pipe(from, join, cross, Query.orderBy(ids.id))
  const grouped = Query.select({
    kinds: Postgres.Function.arrayAgg(kind).pipe(Aggregate.orderBy(ids.id))
  }).pipe(from, join, cross)
  const db = Postgres.Executor.make()
  const rows = await runPostgres(db.execute(direct))
  expect(rows).toEqual([
    { kind: "number", portable: "number", sqlNull: null, jsonNull: "null" },
    { kind: null, portable: null, sqlNull: null, jsonNull: "null" }
  ])
  expect(rows.every(Schema.is(Query.resultSchema(direct)))).toBe(true)
  const arrays = await runPostgres(db.execute(grouped))
  expect(arrays).toEqual([{ kinds: ["number", null] }])
  expect(arrays.every(Schema.is(Query.resultSchema(grouped)))).toBe(true)
  const present = grouped.pipe(Query.where(Query.isNotNull(docs.id)))
  expect(await runPostgres(db.execute(present))).toEqual([{ kinds: ["number"] }])
  expect(Schema.is(Query.resultSchema(present))(arrays[0])).toBe(false)
})

test("native JSON type inspection distinguishes SQL NULL from a portable conversion", async () => {
  const ids = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("ids"))
  const docs = Query.values([{ id: 1 }]).pipe(Query.as("docs"))
  const join = Query.leftJoin(docs, Query.eq(docs.id, ids.id))
  const missing = Query.where(Query.isNull(docs.id))
  const value = Json.toJson(docs.id)
  const sqlNull = Json.toJson(null)
  const jsonNull = Json.toJson(Query.literal(null))
  const mysql = Query.select({
    kind: Mysql.Json.typeOf(value), sqlNull: Mysql.Json.typeOf(sqlNull), jsonNull: Mysql.Json.typeOf(jsonNull)
  }).pipe(Query.from(ids), join, missing)
  const sqlite = Query.select({
    kind: Sqlite.Json.typeOf(value), sqlNull: Sqlite.Json.typeOf(sqlNull), jsonNull: Sqlite.Json.typeOf(jsonNull)
  }).pipe(Query.from(ids), join, missing)
  const myRows = await runMysql(Mysql.Executor.make().execute(mysql))
  const sqliteRows = await Effect.runPromise(Sqlite.Executor.make().execute(sqlite).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(myRows).toEqual([{ kind: "NULL", sqlNull: null, jsonNull: "NULL" }])
  expect(sqliteRows).toEqual([{ kind: "null", sqlNull: null, jsonNull: "null" }])
  expect(myRows.every(Schema.is(Query.resultSchema(mysql)))).toBe(true)
  expect(sqliteRows.every(Schema.is(Query.resultSchema(sqlite)))).toBe(true)
  expect(Schema.is(Query.resultSchema(mysql))({ ...myRows[0], kind: null })).toBe(false)
  expect(Schema.is(Query.resultSchema(sqlite))({ ...sqliteRows[0], kind: null })).toBe(false)
})
