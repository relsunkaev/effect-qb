import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Projection, Query, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import { unsafeAny } from "../../helpers/unsafe.ts"

const books = Table.make("books", {
  id: Column.int(), title: Column.text(), subtitle: Column.text().pipe(Column.nullable),
  details: Pg.Column.jsonb(Schema.Struct({ price: Schema.FiniteFromString }).pipe(Schema.encodeKeys({ price: "amount" })))
})
const renderer = Pg.Renderer.make()

test("PostgreSQL collection aggregates preserve parameters and explicit SQL NULLs", () => {
  const query = Query.select({
    ids: Pg.Function.arrayAgg(books.id), titles: Pg.Function.stringAgg(books.title, " -- "),
    subtitles: Pg.Function.jsonAgg(books.subtitle), byId: Pg.Function.jsonObjectAgg(books.id, books.title)
  }).pipe(Query.from(books))
  const rendered = renderer.render(query)
  expect(rendered.sql).toContain('array_agg("books"."id")')
  expect(rendered.sql).toContain('string_agg("books"."title", cast($1 as text))')
  expect(rendered.sql).toContain('json_agg("books"."subtitle")')
  expect(rendered.sql).toContain('json_object_agg("books"."id", "books"."title")')
  expect(rendered.params).toEqual([" -- "])
  const valid = Schema.is(Query.resultSchema(query))
  expect(valid({ ids: null, titles: null, subtitles: null, byId: null })).toBe(true)
  expect(valid({ ids: [1], titles: "A", subtitles: [null], byId: { 1: "A" } })).toBe(true)
  expect(valid({ ids: [null], titles: "A", subtitles: [null], byId: { 1: "A" } })).toBe(false)
})

test("native array elements are decoded and JSON values retain the stored schema", () => {
  const query = Query.select({
    rows: Pg.Function.arrayAgg(books.details),
    stored: Pg.Function.jsonbAgg(books.details),
    prices: Pg.Function.jsonbObjectAgg(books.id, books.details)
  }).pipe(Query.from(books))
  const projection = Projection.compile(query)
  const rendered = renderer.render(query)
  const details = { amount: "42" }
  const input = { rows: [details], stored: [details], prices: { 1: details } }
  const row = projection.decode(rendered, input)
  expect(row).toEqual({ ...input, rows: [{ price: 42 }] })
  const valid = Schema.is(projection.schema)
  expect(valid(row)).toBe(true)
  expect(valid(input)).toBe(false)
  expect(valid({ ...row, prices: { 1: { price: 42 } } })).toBe(false)
  expect(() => projection.decode(rendered, { ...input, rows: [{ amount: "abc" }] })).toThrow()
})

test("JSON builders preserve null elements and stored keys through collection wrappers", () => {
  const authors = Table.make("authors", { id: Column.int() })
  const query = Query.select({
    wrapped: Pg.Jsonb.buildObject({
      ids: Pg.Function.jsonbAgg(books.id),
      details: Pg.Function.arrayAgg(books.details)
    }),
    tuple: Pg.Jsonb.buildArray(Query.coalesce(Pg.Function.jsonbAgg(books.details), Pg.Jsonb.buildArray()))
  }).pipe(Query.from(authors), Query.leftJoin(books, Query.eq(books.id, authors.id)))
  const details = [{ amount: "42" }, null]
  const input = { wrapped: { ids: [1, null], details }, tuple: [details] } as const
  const projection = Projection.compile(query)
  expect(projection.decode(renderer.render(query), input)).toEqual(input)
  const valid = Schema.is(projection.schema)
  expect(valid(input)).toBe(true)
  expect(valid({ ...input, wrapped: { ...input.wrapped, details: [{ price: 42 }] } })).toBe(false)
})

test("native arrays use scalar wire conversions and respect mapping precedence", () => {
  const values = Table.make("samples", {
    data: Column.json(Schema.String),
    at: Column.time(),
    title: Column.text().pipe(Column.driverValueMapping({ fromDriver: value => "column:" + String(value) }))
  })
  const query = Query.select({
    strings: Pg.Function.arrayAgg(values.data), times: Pg.Function.arrayAgg(values.at),
    titles: Pg.Function.arrayAgg(values.title)
  }).pipe(Query.from(values))
  const projection = Projection.compile(query)
  const rendered = renderer.render(query)
  const input = { strings: ["1", "false", "null", "{}"], times: [1_200_000n], titles: ["A"] }
  expect<unknown>(projection.decode(rendered, input, { valueMappings: { text: { fromDriver: () => "text" } } }))
    .toEqual({ ...input, times: ["00:00:01.2"], titles: ["column:A"] })
  expect(projection.decode(rendered, input, { valueMappings: { "text[]": { fromDriver: () => ["array"] } } }).titles)
    .toEqual(["array"])
})

test("PostgreSQL collections reject incompatible operands in JavaScript", () => {
  expect(() => Pg.Function.arrayAgg(unsafeAny(Query.count(books.id)))).toThrow()
  expect(() => unsafeAny(Pg.Function.jsonAgg)(Query.rowNumber({ orderBy: [{ value: books.id }] }))).toThrow()
  expect(() => unsafeAny(Pg.Function.jsonAgg)(Query.column("title", My.Type.tinytext()))).toThrow()
  expect(() => unsafeAny(Pg.Function.jsonbObjectAgg)(books.subtitle, books.id)).toThrow()
  expect(() => unsafeAny(Pg.Function.jsonObjectAgg)(books.details, books.title)).toThrow()
  expect(() => unsafeAny(Pg.Function.stringAgg)(books.title, books.id)).toThrow()
  expect(() => unsafeAny(Pg.Function.stringAgg)(books.id, ", ")).toThrow()
})
