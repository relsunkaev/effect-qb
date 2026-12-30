import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Json, Projection, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { jsonScenarios } from "../conformance/json.js"

const docs = Table.make("json_arrays", { values: Column.json(Schema.Array(Schema.String)) })
const pg = Pg.Renderer.make()
const my = My.Renderer.make()
const sq = Sq.Renderer.make()

test("each JSON operation and path is restricted to the engines supporting it", () => {
  for (const [feature, { plan, supported }] of Object.entries(jsonScenarios)) {
    const analysis = Query.analyze(plan)
    expect(analysis.requirements.some(name => name === feature)).toBe(true)
    expect(analysis.dialects).toEqual(supported)
  }
  const insert = Json.insert(docs.values[0]!, "new")
  expect(Projection.describe(insert).requirements).toEqual(["jsonInsertArrayIndex"])
  const nested = Query.select({ object: Json.buildObject({ insert }) }).pipe(Query.from(docs))
  expect(Query.analyze(nested).dialects).toEqual(["postgres", "mysql"])
})

test("fractional and unsafe dynamic positions fail before a query reaches a driver", () => {
  for (const index of [0.5, -1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => Json.index(index)).toThrow(RangeError)
    expect(() => Json.focus().index(index)).toThrow(RangeError)
    expect(() => Json.slice(index, 2)).toThrow(RangeError)
    expect(() => Pg.Jsonb.slice(0, index)).toThrow(RangeError)
    expect(() => docs.values[index]).toThrow(RangeError)
  }
  const indexed = (index: number) => Query.select({ value: Json.get(docs.values, Json.index(index)) }).pipe(Query.from(docs))
  expect(() => pg.render(indexed(2147483648))).toThrow("signed 32-bit")
  expect(() => my.render(indexed(4294967296))).toThrow("32-bit offset")
  expect(sq.render(indexed(-1)).params).toEqual(["$[#-1]"])
})

test("MySQL keeps native length separate from the portable scalar contract", () => {
  const doc = Json.toJson("value")
  const query = Query.select({ portable: Json.length(doc), native: My.Json.length(doc) })
  const { sql } = my.render(query)
  expect(sql.match(/case when json_type/g)).toHaveLength(1)
  expect(sql.match(/json_length\(/g)).toHaveLength(2)
  expect(Query.analyze(query).dialects).toEqual(["mysql"])
})

test("grouping keeps portable and native JSON lengths separate", () => {
  const portable = Json.length(docs.values)
  const native = My.Json.length(docs.values)
  const grouped = Query.select({ portable, native, count: Query.count(docs.values) }).pipe(
    Query.from(docs), Query.groupBy(portable, native)
  )
  const group = my.render(grouped).sql.split(" group by ")[1]
  expect(group).toContain("case when json_type(")
  expect(group).toContain("end), json_length(")
})

test("portable length counts arrays and objects even when the JSON shape is unknown", () => {
  const db = Sq.Executor.make()
  const opaque = Table.make("opaque", {
    id: Column.int().pipe(Column.primaryKey),
    value: Column.json(Schema.Unknown)
  })
  const query = Query.select({ n: Json.length(opaque.value) }).pipe(Query.from(opaque), Query.orderBy(opaque.id))
  return Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Query.createTable(opaque))
    yield* db.execute(Query.insert(opaque, { id: 1, value: ["one", "two"] }))
    yield* db.execute(Query.insert(opaque, { id: 2, value: { count: 42 } }))
    yield* db.execute(Query.insert(opaque, { id: 3, value: false }))
    expect(yield* db.execute(query)).toEqual([{ n: 2 }, { n: 1 }, { n: null }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})
