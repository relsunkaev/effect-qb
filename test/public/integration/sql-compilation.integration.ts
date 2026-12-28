import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Function, Query, Statement, Table } from "#standard"
import * as Pg from "#postgres"
import { runPostgres } from "./helpers.ts"

test("PostgreSQL MERGE leaves both matched and missing rows alone for false or null actions", async () => {
  const current = Table.make("existing_rows", { id: Column.int() })
  const incoming = Table.make("incoming_rows", { id: Column.int() })
  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table existing_rows (id int) on commit drop")
    yield* sql.unsafe("create temporary table incoming_rows (id int) on commit drop")
    yield* sql.unsafe("insert into existing_rows values (1)")
    yield* sql.unsafe("insert into incoming_rows values (1), (2)")
    const db = Pg.Executor.make()
    const count = Query.count(incoming.id)
    const grouped = Query.select({ id: incoming.id, above: Query.gt(count, incoming.id) }).pipe(
      Query.from(incoming), Query.orderBy(incoming.id), Query.having(Query.gt(incoming.id, 0)),
      Query.groupBy(incoming.id)
    )
    expect(yield* db.prepare(grouped).execute).toEqual([{ id: 1, above: false }, { id: 2, above: false }])
    for (const predicate of [false, null]) {
      const merge = Query.merge(current, incoming, Query.eq(current.id, incoming.id), {
        whenMatched: { predicate, delete: true },
        whenNotMatched: { predicate, values: { id: incoming.id } }
      })
      yield* db.prepare(merge).execute
      expect(yield* sql.unsafe("select id from existing_rows")).toEqual([{ id: 1 }])
    }
  })))
})

test("PostgreSQL resolves array indexes as integers and preserves CHAR and BIT input lengths", async () => {
  const request = Statement.make({
    items: Pg.Column.jsonb(Schema.Array(Schema.String)),
    label: Column.char(4),
    bits: Pg.Column.bit()
  }, ({ items, label, bits }) => Query.select({
    first: items[0]!,
    second: items[1]!.pipe(Pg.Jsonb.text),
    remainder: Pg.Jsonb.delete(items, Pg.Jsonb.index(0)),
    label,
    bits
  }))
  // The native driver lacks a binary BIT codec. Convert at the result boundary
  // so expressions inside the database retain their original PostgreSQL type.
  const executor = Pg.Executor.make({ valueMappings: { bit: { selectSql: sql => `(${sql})::text` } } })
  const rows = await runPostgres(executor.prepare(request).execute({
    items: ["one", "two"], label: "abc", bits: "101"
  }))
  expect<unknown>(rows).toEqual([{ first: "one", second: "two", remainder: ["two"], label: "abc", bits: "101" }])
})

test("PostgreSQL resolves parameterized series and decodes every value, including fractional steps", async () => {
  const series = Pg.Query.generateSeries(1, 2, 0.5, "steps")
  const plan = Query.select({ value: series.value }).pipe(Query.from(series))
  const rows = await runPostgres(Pg.Executor.make().execute(plan))
  expect(rows).toEqual([{ value: 1 }, { value: 1.5 }, { value: 2 }])
})

test("PostgreSQL UNNEST binds all-null columns and mixed numeric arrays in one statement", async () => {
  const readings = Table.make("readings", {
    label: Column.text().pipe(Column.nullable),
    sample: Column.real(),
    total: Column.real()
  })
  const source = Query.unnest({
    label: [null, null], sample: [1, 1.5], total: [1, 2147483648]
  }, "seed")
  const insert = Query.insert(readings).pipe(Query.from(source))
  expect(Pg.Renderer.make().render(insert).params).toEqual([2, ["1", "1.5"], ["1", "2147483648"]])
  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table readings (label text, sample real, total real) on commit drop")
    yield* Pg.Executor.make().execute(insert)
    const rows = yield* sql.unsafe("select * from readings order by sample")
    expect(rows).toEqual([{ label: null, sample: 1, total: 1 }, { label: null, sample: 1.5, total: 2147483648 }])
  })))
})

test("PostgreSQL intersects the entire left union, including its limited operands", async () => {
  const series = Pg.Query.generateSeries(1, 2, 1, "two_rows")
  const all = Query.select({ value: series.value }).pipe(Query.from(series))
  const first = all.pipe(Query.orderBy(series.value), Query.limit(1))
  const last = all.pipe(Query.orderBy(series.value, "desc"), Query.limit(1))
  const plan = Query.intersect(Query.union(first, last), last)
  expect(await runPostgres(Pg.Executor.make().execute(plan))).toEqual([{ value: 2 }])
})

test("PostgreSQL compares projected numbers numerically and matches grouped expressions", async () => {
  const ten = Query.select({ n: Query.literal(10) }).pipe(Query.with("ten"))
  const plan = Query.select({ value: Function.add(ten.n, 0.5), count: Function.count(ten.n) }).pipe(
    Query.from(ten),
    Query.where(Query.gt(ten.n, 9)),
    Query.groupBy(Function.add(ten.n, 0.5))
  )
  const rows = await runPostgres(Pg.Executor.make().execute(plan))
  expect<unknown>(rows).toEqual([{ value: 10.5, count: "1" }])
})

test("portable subqueries retain the PostgreSQL source and compare its scalar result", async () => {
  const series = Pg.Query.generateSeries(2, 3)
  const rows = Query.select({ n: series.value }).pipe(Query.from(series))
  const first = rows.pipe(Query.orderBy(series.value), Query.limit(1))
  const plan = Query.select({
    n: Query.scalar(first),
    present: Query.exists(rows),
    member: Query.inSubquery(3, rows),
    equal: Query.compareAny(2, rows, "eq"),
    greater: Query.compareAll(2, rows, "gt")
  })
  expect(await runPostgres(Pg.Executor.make().execute(plan))).toEqual([
    { n: 2, present: true, member: true, equal: true, greater: false }
  ])
})
