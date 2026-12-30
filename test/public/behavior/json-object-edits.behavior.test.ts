import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const note = Schema.Struct({ note: Schema.optionalKey(Schema.String) })
const docs = Table.make("json_edits", {
  id: Column.int().pipe(Column.primaryKey),
  item: Column.json(note),
  pair: Column.json(Schema.Struct({ a: Schema.String, b: Schema.String })),
  dict: Column.json(Schema.Record(Schema.String, Schema.NumberFromString))
})

test("SQLite inserts absent keys, retains present values and edits one key per path", () => {
  const db = Sq.Executor.make()
  const edits = (key: "a" | "b", dynamic: string) => Query.select({
    item: Json.insert(docs.item, Json.key("note"), 42),
    dict: Json.insert(docs.dict, Json.key("note"), 42),
    changed: docs.pair.pipe(Json.replace(Json.focus().key(key), 1)),
    dynamic: Json.set(docs.pair, Json.key(dynamic), 2),
    removed: Json.remove(docs.pair.pipe(Json.key(key))),
    deleted: Json.delete_(docs.pair.pipe(Json.key(dynamic)))
  }).pipe(Query.from(docs), Query.orderBy(docs.id))
  return Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Query.createTable(docs))
    const pair = { a: "one", b: "two" }
    yield* db.execute(Query.insert(docs, { id: 1, item: {}, pair, dict: { other: 5 } }))
    yield* db.execute(Query.insert(docs, { id: 2, item: { note: "kept" }, pair, dict: { note: 7, other: 5 } }))
    const results = yield* db.execute(edits("a", "b"))
    const common = {
      changed: { a: 1, b: "two" }, dynamic: { a: "one", b: 2 },
      removed: { b: "two" }, deleted: { a: "one" }
    } as const
    expect(results).toEqual([
      { ...common, item: { note: 42 }, dict: { note: 42, other: "5" } },
      { ...common, item: { note: "kept" }, dict: { note: "7", other: "5" } }
    ])
    const item = Json.insert(docs.item, Json.key("note"), "new")
    const dict = Json.insert(docs.dict, Json.key("note"), "42")
    yield* db.execute(Query.update(docs, { item, dict }))
    const whole = Query.select({ item: docs.item, dict: docs.dict }).pipe(Query.from(docs), Query.orderBy(docs.id))
    expect(yield* db.execute(whole)).toEqual([
      { item: { note: "new" }, dict: { note: 42, other: 5 } },
      { item: { note: "kept" }, dict: { note: 7, other: 5 } }
    ])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})

test("edited record keys have their own schema while matching siblings retain theirs", () => {
  const records = Table.make("records", {
    patterned: Column.json(Schema.Record(Schema.TemplateLiteral(["entry-", Schema.String]), Schema.String)),
    nested: Column.json(Schema.Record(Schema.String, note))
  })
  const updated = Json.insert(records.patterned, Json.key("entry-a"), 42)
  const accepts = Schema.is(Query.resultSchema(Query.select({
    updated,
    extra: Json.insert(records.patterned, Json.key("other"), 42),
    nested: Json.set(records.nested, Json.focus().key("entry").key("note"), 42)
  }).pipe(Query.from(records))))
  const row = { updated: { "entry-a": 42, "entry-b": "ok" }, extra: { other: 42 }, nested: {} }
  expect(accepts(row)).toBe(true)
  expect(accepts({ ...row, updated: { "entry-a": "kept" }, nested: { entry: { note: 42 } } })).toBe(true)
  expect(accepts({ ...row, updated: { "entry-a": 42, "entry-b": 42 } })).toBe(false)
  expect(accepts({ ...row, extra: { other: "wrong" } })).toBe(false)
  expect(accepts({ ...row, nested: { sibling: { note: 42 } } })).toBe(false)
})

test("stripNulls preserves optional members at each level and keeps required parents", () => {
  const data = Table.make("nested", {
    doc: Pg.Column.jsonb(Schema.Struct({
      optional: Schema.optionalKey(note),
      child: Schema.Struct({ note: Schema.optionalKey(Schema.String), label: Schema.NullOr(Schema.String) })
    }))
  })
  const accepts = Schema.is(Query.resultSchema(Query.select({ doc: Pg.Jsonb.stripNulls(data.doc) }).pipe(Query.from(data))))
  expect(accepts({ doc: { child: {} } })).toBe(true)
  expect(accepts({ doc: { optional: {}, child: { label: "kept" } } })).toBe(true)
  expect(accepts({ doc: { child: { label: null } } })).toBe(false)
  expect(accepts({ doc: {} })).toBe(false)
})

test("nested object insertions render their input document once per operation", () => {
  const path = Json.focus().key("profile").key("note")
  const initial = Json.toJson({ profile: {} })
  const once = Json.insert(initial, path, "first")
  const twice = Json.insert(once, path, "second")
  const query = Query.select({ edited: Json.insert(twice, path, "third") })
  const postgres = Pg.Renderer.make().render(query)
  const sqlite = Sq.Renderer.make().render(query)
  expect(postgres.sql.match(/jsonb_set\(/g)).toHaveLength(3)
  expect(sqlite.sql.match(/json_insert\(/g)).toHaveLength(3)
})

test("SQLite edits an existing parent without manufacturing a partial object when it is absent", () => {
  const db = Sq.Executor.make()
  const nested = Table.make("nested_docs", {
    id: Column.int().pipe(Column.primaryKey),
    payload: Column.json(Schema.Struct({
      profile: Schema.optionalKey(Schema.Struct({ name: Schema.String, note: Schema.optionalKey(Schema.String) }))
    }))
  })
  const notePath = Json.focus().key("profile").key("note")
  const inserted = Json.insert(nested.payload, notePath, "new")
  const changed = Json.set(nested.payload, notePath, "changed")
  const editedTwice = inserted.pipe(Json.replace(notePath, "changed"))
  const read = Query.select({ inserted, changed, editedTwice }).pipe(Query.from(nested), Query.orderBy(nested.id))
  return Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Query.createTable(nested))
    yield* db.execute(Query.insert(nested, { id: 1, payload: {} }))
    yield* db.execute(Query.insert(nested, { id: 2, payload: { profile: { name: "Ada" } } }))
    const saved = { profile: { name: "Ada", note: "changed" } }
    expect(yield* db.execute(read)).toEqual([
      { inserted: {}, changed: {}, editedTwice: {} },
      { inserted: { profile: { name: "Ada", note: "new" } }, changed: saved, editedTwice: saved }
    ])
    yield* db.execute(Query.update(nested, { payload: editedTwice }))
    const whole = Query.select({ payload: nested.payload }).pipe(Query.from(nested), Query.orderBy(nested.id))
    expect(yield* db.execute(whole)).toEqual([{ payload: {} }, { payload: saved }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})

test("SQLite creates complete nested containers without losing required siblings", () => {
  const db = Sq.Executor.make()
  const entry = Schema.Struct({ id: Schema.Number, note: Schema.optionalKey(Schema.String) })
  const nested = Table.make("focus_parents", {
    id: Column.int().pipe(Column.primaryKey),
    payload: Column.json(Schema.Struct({
      profile: Schema.optionalKey(Schema.Struct({
        name: Schema.String,
        address: Schema.optionalKey(Schema.Struct({ city: Schema.String }))
      })),
      items: Schema.Array(entry),
      members: Schema.Record(Schema.String, entry)
    }))
  })
  const city = Json.focus().key("profile").key("address").key("city")
  const first = Json.focus().key("items").index(0).key("note")
  const member = Json.focus().key("members").key("a").key("note")
  const withCity = Json.insert(nested.payload, city, "Paris")
  const withNote = withCity.pipe(Json.replace(first, "first"))
  const updated = Json.insert(withNote, member, "entry")
  const read = Query.select({ payload: nested.payload }).pipe(Query.from(nested), Query.orderBy(nested.id))
  return Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Query.createTable(nested))
    const empty = { items: [], members: {} }
    yield* db.execute(Query.insert(nested, { id: 1, payload: empty }))
    yield* db.execute(Query.insert(nested, {
      id: 2,
      payload: { profile: { name: "Ada" }, items: [{ id: 3 }], members: { a: { id: 4 } } }
    }))
    yield* db.execute(Query.update(nested, { payload: updated }))
    expect(yield* db.execute(read)).toEqual([
      { payload: empty },
      { payload: {
        profile: { name: "Ada", address: { city: "Paris" } },
        items: [{ id: 3, note: "first" }],
        members: { a: { id: 4, note: "entry" } }
      } }
    ])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})

test("SQLite retains native parent creation for opaque JSON and new paths", () => {
  const db = Sq.Executor.make()
  const opaque = Table.make("opaque_parent", { payload: Column.json(Schema.Unknown) })
  const path = Json.focus().key("profile").key("city")
  const read = Query.select({
    inserted: Json.insert(opaque.payload, path, "Paris"),
    changed: Json.set(Json.toJson({}), path, "Paris"),
    existingOnly: Json.set(opaque.payload, path, "Paris", { createMissing: false })
  }).pipe(Query.from(opaque))
  return Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Query.createTable(opaque))
    yield* db.execute(Query.insert(opaque, { payload: {} }))
    const created = { profile: { city: "Paris" } }
    expect(yield* db.execute(read)).toEqual<unknown>([{ inserted: created, changed: created, existingOnly: {} }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})

test("untyped JSON assignments cannot store incompatible literals in optional keys or records", async () => {
  const db = Sq.Executor.make()
  const update = Query.update as (table: typeof docs, patch: object) => any
  const bad = [
    { item: Json.insert(docs.item, Json.key("note"), 42) },
    { dict: Json.insert(docs.dict, Json.key("other"), 42) },
    { pair: Json.set(docs.pair, Json.key("a"), 42) }
  ]
  const pair = { a: "first", b: "second" }
  await Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Query.createTable(docs))
    yield* db.execute(Query.insert(docs, { id: 1, pair, item: {}, dict: {} }))
    for (const patch of bad) {
      const result = yield* Effect.exit(Effect.suspend(() => db.execute(update(docs, patch))))
      expect(result._tag).toBe("Failure")
    }
    // INSERT on an existing required key is a no-op. Its fallback can have a different type.
    yield* db.execute(Query.update(docs, { pair: Json.insert(docs.pair, Json.key("a"), 42) }))
    expect(yield* db.execute(Query.select(docs.columns).pipe(Query.from(docs)))).toEqual([{ id: 1, pair, item: {}, dict: {} }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))))
})
