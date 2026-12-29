import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Cast, Column, Query, Statement, Table, Type } from "effect-qb"
import * as Aggregate from "effect-qb/aggregate"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"

const books = Table.make("qb_collection_books", {
  id: Column.int(), title: Column.text(), subtitle: Column.text().pipe(Column.nullable),
  amount: Column.bigint(), token: Pg.Column.jsonb(Schema.String), added: Column.time(),
  details: Column.json(Schema.Struct({ price: Schema.FiniteFromString }).pipe(Schema.encodeKeys({ price: "stored_price" })))
})
const ascending = Aggregate.orderBy(books.id)
const ids = Pg.Function.arrayAgg(books.id).pipe(ascending)
const report = Query.select({
  ids, defaults: Query.coalesce(ids, Cast.to("{}", Pg.Type.array(Type.int()))),
  titles: Pg.Function.stringAgg(books.title, " | ").pipe(ascending),
  missing: Pg.Function.stringAgg(books.subtitle, ","),
  details: Pg.Function.arrayAgg(books.details).pipe(ascending),
  tokens: Pg.Function.arrayAgg(books.token).pipe(ascending),
  times: Pg.Function.arrayAgg(books.added).pipe(ascending),
  prices: Pg.Function.jsonbAgg(books.details).pipe(ascending),
  amounts: Pg.Function.jsonAgg(books.amount).pipe(ascending),
  byId: Pg.Function.jsonObjectAgg(books.id, books.title),
  byTitle: Pg.Function.jsonbObjectAgg(books.title, books.subtitle)
}).pipe(Query.from(books))

test("PostgreSQL aggregates decode native arrays, retain encoded JSON, and return SQL NULL on empty input", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Pg.Executor.make().pipe(Pg.Executor.readOnly)
    yield* sql.unsafe(`create temporary table qb_collection_books (
      id int, title text, subtitle text, amount bigint, token jsonb, added time, details json
    ) on commit drop`)
    yield* sql.unsafe(`insert into qb_collection_books values
      (2, 'B', null, 9007199254740993, '"null"', '00:00:01.2', '{"stored_price":"50"}'),
      (1, 'A', null, 9007199254740992, '"42"', '01:02:03', '{"stored_price":"40"}')`)
    const expected = [{
      ids: [1, 2], defaults: [1, 2], titles: "A | B", missing: null,
      details: [{ price: 40 }, { price: 50 }], tokens: ["42", "null"], times: ["01:02:03", "00:00:01.2"],
      prices: [{ stored_price: "40" }, { stored_price: "50" }],
      amounts: ["9007199254740992", "9007199254740993"], byId: { 1: "A", 2: "B" }, byTitle: { A: null, B: null }
    }]
    const rows = yield* db.execute(report)
    expect<unknown>(rows).toEqual(expected)
    expect(rows.every(Schema.is(Query.resultSchema(report)))).toBe(true)
    const prepared = db.prepare(Statement.make({ fromId: books.id }, ({ fromId }) =>
      report.pipe(Query.where(Query.gte(books.id, fromId)))))
    expect<unknown>(yield* prepared.execute({ fromId: 1 })).toEqual(expected)
    expect(yield* prepared.execute({ fromId: 3 })).toEqual([{
      ids: null, defaults: [], titles: null, missing: null, details: null, tokens: null,
      times: null, prices: null, amounts: null, byId: null, byTitle: null
    }])
  })))))

test("outer-joined rows retain null elements and FILTER can remove them", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const authors = Table.make("qb_collection_authors", { id: Column.int() })
    yield* sql.unsafe("create temporary table qb_collection_authors (id int) on commit drop")
    yield* sql.unsafe("create temporary table qb_collection_books (id int, title text) on commit drop")
    yield* sql.unsafe("insert into qb_collection_authors values (1), (2)")
    yield* sql.unsafe("insert into qb_collection_books values (1, 'A')")
    const order = Aggregate.orderBy(authors.id)
    const query = Query.select({
      ids: Pg.Function.arrayAgg(books.id).pipe(order),
      titles: Pg.Function.jsonAgg(books.title).pipe(order),
      fallback: Query.coalesce(Pg.Function.jsonbAgg(books.title).pipe(order), Pg.Jsonb.buildArray()),
      nested: Pg.Function.jsonbAgg(Pg.Jsonb.buildObject({ id: authors.id, title: books.title })).pipe(order),
      wrapped: Pg.Jsonb.buildObject({ arr: Pg.Function.jsonbAgg(books.id).pipe(order) }),
      matched: Pg.Function.arrayAgg(books.id).pipe(Aggregate.filter(Query.isNotNull(books.id)))
    }).pipe(Query.from(authors), Query.leftJoin(books, Query.eq(books.id, authors.id)))
    const rows = yield* Pg.Executor.make().execute(query)
    expect(rows).toEqual([{
      ids: [1, null], titles: ["A", null], fallback: ["A", null],
      nested: [{ id: 1, title: "A" }, { id: 2, title: null }], wrapped: { arr: [1, null] }, matched: [1]
    }])
    expect(rows.every(Schema.is(Query.resultSchema(query)))).toBe(true)
    const partition = Query.over(Pg.Function.arrayAgg(books.id), { partitionBy: [authors.id] })
    const windowed = Query.select({
      ids: partition,
      fallback: Query.coalesce(partition, Cast.to("{}", Pg.Type.array(Type.int())))
    }).pipe(Query.from(authors), Query.leftJoin(books, Query.eq(books.id, authors.id)), Query.orderBy(authors.id))
    expect(yield* Pg.Executor.make().execute(windowed)).toEqual([
      { ids: [1], fallback: [1] }, { ids: [null], fallback: [null] }
    ])
  })))))
