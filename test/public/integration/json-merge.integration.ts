import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Sq from "#sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const left = { nested: { left: 1, shared: "old" }, items: [1], removed: "value" } as const
const right = { nested: { right: 2, shared: "new" }, items: [2], removed: null } as const

const docs = Table.make("merge_nullable_docs", {
  id: Column.int(),
  sqlCount: Column.int().pipe(Column.nullable),
  doc: Column.json(Schema.Struct({ count: Schema.NumberFromString })).pipe(Column.nullable)
})
const flags = {
  key: Json.hasKey(docs.doc, "count"),
  any: Json.hasAnyKeys(docs.doc, "count"),
  all: Json.hasAllKeys(docs.doc, "count"),
  path: Json.pathExists(docs.doc.count)
}
const present = { key: true, any: true, all: true, path: true }
const absent = { key: null, any: null, all: null, path: null }
const optional = Table.make("optional_merge_doc", { id: Column.int() })
const encodedRow = Query.insert(docs, { id: 1, sqlCount: 42, doc: { count: 42 } })
const nullRow = Query.insert(docs, { id: 2, doc: null })

test("explicit Postgres JSON conversions change the SQL type and return the stored shape", async () => {
  const codec = Schema.Struct({ count: Schema.NumberFromString })
  const source = Table.make("conversion_docs", { a: Column.json(codec), b: Pg.Column.jsonb(codec) })
  const executor = Pg.Executor.make()
  const binary = Pg.Jsonb.toJsonb(source.a)
  const json = Json.toJson(source.b)
  const result = await runPostgres(Effect.gen(function*() {
    yield* executor.execute(Query.createTable(source))
    yield* executor.execute(Query.insert(source, { a: { count: 1 }, b: { count: 2 } }))
    const converted = Query.select({ binary, json }).pipe(Query.from(source))
    const sql = Pg.Renderer.make().render(converted).sql
    expect(sql).toContain('to_jsonb("conversion_docs"."a")')
    expect(sql).toContain('to_json("conversion_docs"."b")')
    return yield* executor.execute(converted)
  }).pipe(Effect.ensuring(executor.execute(Query.dropTable(source, { ifExists: true })).pipe(Effect.orDie))))
  expect(result).toEqual([{ binary: { count: "1" }, json: { count: "2" } }])
})

test("postgres JSON merge uses shallow key replacement and concatenates arrays", async () => {
  const executor = Pg.Executor.make()
  const result = await runPostgres(Effect.gen(function*() {
    yield* executor.execute(Query.createTable(docs))
    yield* executor.execute(Query.createTable(optional))
    yield* executor.execute(encodedRow)
    yield* executor.execute(nullRow)
    return yield* executor.execute(Query.select({
      flags,
      merged: Pg.Jsonb.merge(left, right),
      concatenated: Pg.Json.concat([1, 2], { name: "value" }),
      jsonNull: Pg.Jsonb.concat(null, "value"),
      scalar: Pg.Json.concat(Json.toJson(docs.sqlCount), ["value"]),
      optionalScalar: Pg.Json.concat(Json.toJson(optional.id), ["value"]),
      nullable: Pg.Json.merge(docs.doc, { other: true })
    }).pipe(
      Query.from(docs),
      Query.leftJoin(optional, Query.eq(optional.id, docs.id)),
      Query.where(Query.isNull(optional.id)),
      Query.orderBy(docs.id)
    ))
  }).pipe(Effect.ensuring(Effect.gen(function*() {
    yield* executor.execute(Query.dropTable(optional, { ifExists: true }))
    yield* executor.execute(Query.dropTable(docs, { ifExists: true }))
  }).pipe(Effect.orDie))))
  expect(result).toEqual([
    { merged: right, concatenated: [1, 2, { name: "value" }], jsonNull: [null, "value"], scalar: [42, "value"], optionalScalar: null, flags: present, nullable: { count: "42", other: true } },
    { merged: right, concatenated: [1, 2, { name: "value" }], jsonNull: [null, "value"], scalar: null, optionalScalar: null, flags: absent, nullable: null }
  ])
})

test("mysql JSON merge recursively preserves both values of duplicate keys", async () => {
  const executor = My.Executor.make()
  const result = await runMysql(Effect.gen(function*() {
    yield* executor.execute(Query.createTable(docs))
    yield* executor.execute(Query.createTable(optional))
    yield* executor.execute(encodedRow)
    yield* executor.execute(nullRow)
    return yield* executor.execute(Query.select({
      flags,
      merged: My.Json.merge(left, right),
      concatenated: My.Json.concat([1, 2], { name: "value" }),
      jsonNull: My.Json.concat(null, "value"),
      scalar: My.Json.concat(Json.toJson(docs.sqlCount), ["value"]),
      optionalScalar: My.Json.concat(Json.toJson(optional.id), ["value"]),
      nullable: My.Json.merge(docs.doc, { other: true })
    }).pipe(
      Query.from(docs),
      Query.leftJoin(optional, Query.eq(optional.id, docs.id)),
      Query.where(Query.isNull(optional.id)),
      Query.orderBy(docs.id)
    ))
  }).pipe(Effect.ensuring(Effect.gen(function*() {
    yield* executor.execute(Query.dropTable(optional, { ifExists: true }))
    yield* executor.execute(Query.dropTable(docs, { ifExists: true }))
  }).pipe(Effect.orDie))))
  const merged = { nested: { left: 1, right: 2, shared: ["old", "new"] }, items: [1, 2], removed: ["value", null] } as const
  expect(result).toEqual([
    { merged, concatenated: [1, 2, { name: "value" }], jsonNull: [null, "value"], scalar: [42, "value"], optionalScalar: [null, "value"], flags: present, nullable: { count: "42", other: true } },
    { merged, concatenated: [1, 2, { name: "value" }], jsonNull: [null, "value"], scalar: [null, "value"], optionalScalar: [null, "value"], flags: absent, nullable: null }
  ])
})

test("sqlite JSON patch removes null keys and replaces arrays and scalars", async () => {
  const executor = Sq.Executor.make()
  const result = await Effect.runPromise(Effect.gen(function*() {
    yield* executor.execute(Query.createTable(docs))
    yield* executor.execute(Query.createTable(optional))
    yield* executor.execute(encodedRow)
    yield* executor.execute(nullRow)
    return yield* executor.execute(Query.select({
      flags,
      merged: Sq.Json.merge(left, right),
      concatenated: Sq.Json.concat([1, 2], { name: "value", ignored: null }),
      jsonNull: Sq.Json.merge({ value: true }, null),
      scalar: Sq.Json.concat(Json.toJson(docs.sqlCount), ["value"]),
      optionalScalar: Sq.Json.concat(Json.toJson(optional.id), ["value"]),
      nullable: Sq.Json.merge(docs.doc, { other: true })
    }).pipe(
      Query.from(docs),
      Query.leftJoin(optional, Query.eq(optional.id, docs.id)),
      Query.where(Query.isNull(optional.id)),
      Query.orderBy(docs.id)
    ))
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
  const merged = { nested: { left: 1, right: 2, shared: "new" }, items: [2] } as const
  expect(result).toEqual([
    { merged, concatenated: { name: "value" }, jsonNull: null, scalar: ["value"], optionalScalar: ["value"], flags: present, nullable: { count: "42", other: true } },
    { merged, concatenated: { name: "value" }, jsonNull: null, scalar: ["value"], optionalScalar: ["value"], flags: absent, nullable: null }
  ])
})
