import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Column, Json, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres } from "./helpers.ts"

const ids = Query.values([{ id: 1 }]).pipe(Query.as("ids"))
const j = Pg.Jsonb
const agg = Pg.Function.jsonbAgg
const tuple = j.buildArray(j.buildObject({ n: ids.id }))
const original = [[{ n: 1 }]] as const
type Assert<T extends true> = T

test("a choice of complete paths preserves each path's own parent and suffix", async () => {
  const mixed = j.buildArray(j.buildObject({ a: ids.id }), j.buildArray("b"))
  const edits = (first: boolean) => {
    const path = first ? j.focus().index(0).key("a") : j.focus().index(1).index(0)
    return Query.select({
      changed: agg(j.set(mixed, path, true)),
      removed: agg(j.remove(mixed, path)),
      piped: agg(mixed.pipe(j.delete(path)))
    }).pipe(Query.from(ids))
  }
  type Row = Query.ResultRow<ReturnType<typeof edits>>
  type Changed = readonly [{ readonly a: true }, readonly ["b"]] | readonly [{ readonly a: number }, readonly [true]]
  type Matches = Assert<NonNullable<Row["changed"]>[number] extends Changed ? true : false>
  for (const first of [true, false]) {
    const query = edits(first)
    const removed = first ? [[{}, ["b"]]] as const : [[{ a: 1 }, []]] as const
    const expected: Row = {
      changed: first ? [[{ a: true }, ["b"]]] : [[{ a: 1 }, [true]]],
      removed, piped: removed
    }
    const [row] = await runPostgres(Pg.Executor.make().execute(query))
    expect(row).toEqual(expected)
    expect(Schema.is(Query.resultSchema(query))(row)).toBe(true)
  }
})

test("a missing JSON parent leaves each PostgreSQL edit unchanged", async () => {
  const past = Schema.Literal(2).pipe(Schema.brand("Past")).make(2)
  const parent = j.focus().index(past)
  const query = Query.select({
    read: agg(j.get(tuple, parent.key("n"))),
    changed: agg(j.set(tuple, parent.key("n"), true)),
    inserted: agg(j.insert(tuple, parent.key("other"), true)),
    removed: agg(j.remove(tuple, parent.key("n")))
  }).pipe(Query.from(ids))
  type Row = Query.ResultRow<typeof query>
  type Document = NonNullable<Row["changed" | "inserted" | "removed"]>[number]
  type Preserved = Assert<Document extends readonly [{ readonly n: number }] ? true : false>
  const expected: Row = {
    read: [null], changed: original, inserted: original, removed: original
  }
  const [row] = await runPostgres(Pg.Executor.make().execute(query))
  expect(row).toEqual(expected)
  expect(Schema.is(Query.resultSchema(query))(row)).toBe(true)
})

test("a union of JSON positions can edit an existing parent or miss it", async () => {
  const edits = (index: 0 | 2) => {
    const parent = j.focus().index(index)
    return Query.select({
      changed: agg(j.set(tuple, parent.key("n"), true)),
      inserted: agg(j.insert(tuple, parent.key("other"), true)),
      removed: agg(j.remove(tuple, parent.key("n")))
    }).pipe(Query.from(ids))
  }
  type Row = Query.ResultRow<ReturnType<typeof edits>>
  type Length = NonNullable<Row[keyof Row]>[number]["length"]
  type NoAppend = Assert<Length extends 1 ? true : false>
  const hit: Row = { changed: [[{ n: true }]], inserted: [[{ n: 1, other: true }]], removed: [[{}]] }
  const miss: Row = { changed: original, inserted: original, removed: original }
  for (const [index, expected] of [[0, hit], [2, miss]] as const) {
    const query = edits(index)
    const [row] = await runPostgres(Pg.Executor.make().execute(query))
    expect(row).toEqual(expected)
    expect(Schema.is(Query.resultSchema(query))(row)).toBe(true)
  }
})

test("a SQL null document propagates through JSON edits and a WHERE fact narrows it", async () => {
  const docs = Table.make("nullable_edit_documents", {
    id: Column.int(),
    doc: Pg.Column.jsonb(Schema.Struct({ a: Schema.Number, b: Schema.Number })).pipe(Column.nullable)
  })
  const key = j.key("a")
  const query = Query.select({
    removed: agg(j.remove(docs.doc, key)).pipe(Aggregate.orderBy(docs.id)),
    changed: agg(j.set(docs.doc, key, 5)).pipe(Aggregate.orderBy(docs.id)),
    inserted: agg(j.insert(docs.doc, j.key("c"), 3)).pipe(Aggregate.orderBy(docs.id))
  }).pipe(Query.from(docs))
  const known = query.pipe(Query.where(Query.isNotNull(docs.doc)))
  type Present = Query.ResultRow<typeof known>
  type NoNull = Assert<null extends NonNullable<Present[keyof Present]>[number] ? false : true>
  const expected: Query.ResultRow<typeof query> = {
    removed: [{ b: 1 }, null], changed: [{ a: 5, b: 1 }, null], inserted: [{ a: 1, b: 1, c: 3 }, null]
  }
  const rows = await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table nullable_edit_documents (id int, doc jsonb) on commit drop")
    yield* sql.unsafe(`insert into nullable_edit_documents values (1, '{"a":1,"b":1}'), (2, null)`)
    const db = Pg.Executor.make()
    return [yield* db.execute(query), yield* db.execute(known)]
  })))
  expect(rows).toEqual([[expected], [{ removed: [{ b: 1 }], changed: [{ a: 5, b: 1 }], inserted: [{ a: 1, b: 1, c: 3 }] }]])
})

test("projected optional fields remain editable, while stored nulls remain scalar", async () => {
  const shape = Schema.Struct({ a: Schema.Number, b: Schema.Number })
  const docs = Table.make("projected_edit_documents", {
    id: Column.int(),
    doc: Pg.Column.jsonb(Schema.Struct({ item: Schema.optionalKey(shape), scalar: Schema.NullOr(shape) }))
  })
  const fallback = j.buildObject({ a: 0, b: 0 })
  const selection = Query.select({
    id: docs.id, item: docs.doc.item, scalar: docs.doc.scalar,
    resolved: Query.coalesce(docs.doc.item, fallback),
    preserved: Query.coalesce(docs.doc.scalar, fallback)
  }).pipe(Query.from(docs))
  const source = selection.pipe(Query.as("projected"))
  const alias = selection.pipe(Query.with("staged"))
  const lateral = selection.pipe(Query.lateral("related"))
  const key = j.key("a")
  const order = Aggregate.orderBy(source.id)
  const query = Query.select({
    removed: agg(j.remove(source.item, key)).pipe(order),
    resolved: agg(j.remove(source.resolved, key)).pipe(order),
    changed: agg(j.set(source.item, key, 1)).pipe(order),
    added: agg(j.insert(source.item, j.key("c"), 1)).pipe(order)
  }).pipe(Query.from(source))
  const staged = Query.select({ items: agg(j.remove(alias.item, key)).pipe(Aggregate.orderBy(alias.id)) }).pipe(Query.from(alias))
  const related = Query.select({ items: agg(j.remove(lateral.item, key)).pipe(Aggregate.orderBy(lateral.id)) })
    .pipe(Query.from(ids), Query.crossJoin(lateral))
  // @ts-expect-error aliasing a scalar JSON null cannot make it editable
  j.remove(source.scalar, key)
  // @ts-expect-error coalesce leaves the stored JSON null untouched
  j.remove(source.preserved, key)
  // @ts-expect-error a common table expression preserves the same stored-null risk
  j.set(alias.scalar, key, 1)
  // @ts-expect-error lateral columns preserve stored JSON null too
  j.insert(lateral.scalar, j.key("c"), 1)
  const expected: Query.ResultRow<typeof query> = {
    removed: [{ b: 3 }, null], resolved: [{ b: 3 }, { b: 0 }], changed: [{ a: 1, b: 3 }, null], added: [{ a: 2, b: 3, c: 1 }, null]
  }
  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table projected_edit_documents (id int, doc jsonb) on commit drop")
    yield* sql.unsafe(`insert into projected_edit_documents values
      (1, '{"item":{"a":2,"b":3},"scalar":null}'), (2, '{"scalar":null}')`)
    const db = Pg.Executor.make()
    expect(yield* db.execute(query)).toEqual([expected])
    expect(yield* db.execute(staged)).toEqual([{ items: expected.removed }])
    expect(yield* db.execute(related)).toEqual([{ items: expected.removed }])
  })))
})

test("editing an absent array item or object member propagates SQL null", async () => {
  const dynamic = Schema.String.pipe(Schema.brand("Key")).make("item")
  const lookup = (index: number) => Query.select({
    removed: agg(j.remove(j.get(tuple, j.index(index)), j.key("n"))),
    changed: agg(j.set(j.get(tuple, j.index(4)), j.key("n"), 3)),
    inserted: agg(j.insert(j.get(tuple, j.index(4)), j.key("other"), 3)),
    objectMiss: agg(j.set(j.get(j.buildObject({ other: null }), j.key("absent")), j.key("n"), 3)),
    objectHit: agg(j.get(j.buildObject({ item: ids.id }), j.key(dynamic))),
    inline: agg(j.remove(j.get(tuple, j.index(0))))
  }).pipe(Query.from(ids))
  type Row = Query.ResultRow<ReturnType<typeof lookup>>
  type Missing = Assert<NonNullable<Row["inserted" | "changed" | "objectMiss"]>[number] extends null ? true : false>
  const expected: Row = {
    removed: [null], changed: [null], inserted: [null], objectMiss: [null], objectHit: [1], inline: [[]]
  }
  expect(await runPostgres(Pg.Executor.make().execute(lookup(3)))).toEqual([expected])
})

test("a left join can store JSON null inside a builder before projection", async () => {
  const docs = Table.make("joined_edit_documents", {
    id: Column.int(),
    doc: Pg.Column.jsonb(Schema.Struct({ a: Schema.Number, b: Schema.Number }))
  })
  const rows = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("rows"))
  const selection = Query.select({
    id: rows.id,
    item: j.get(j.buildObject({ item: docs.doc }), j.key("item"))
  }).pipe(Query.from(rows), Query.leftJoin(docs, Query.eq(rows.id, docs.id)))
  const source = selection.pipe(Query.as("projected"))
  const alias = selection.pipe(Query.with("staged"))
  const lateral = selection.pipe(Query.lateral("related"))
  const key = j.key("a")
  // @ts-expect-error the unmatched row contains a scalar JSON null
  j.remove(source.item, key)
  // @ts-expect-error a CTE must retain the null introduced by the join
  j.set(alias.item, key, 5)
  // @ts-expect-error lateral projections have the same stored null
  j.insert(lateral.item, j.key("c"), 1)

  const inspect = Query.select({
    kinds: agg(j.typeOf(source.item)).pipe(Aggregate.orderBy(source.id))
  }).pipe(Query.from(source))
  const present = selection.pipe(Query.where(Query.isNotNull(docs.id)), Query.as("present"))
  const edit = Query.select({ removed: agg(j.remove(present.item, key)) }).pipe(Query.from(present))
  const expected: Query.ResultRow<typeof inspect> = { kinds: ["object", "null"] }
  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table joined_edit_documents (id int, doc jsonb) on commit drop")
    yield* sql.unsafe(`insert into joined_edit_documents values (1, '{"a":2,"b":3}')`)
    const db = Pg.Executor.make()
    expect(yield* db.execute(inspect)).toEqual([expected])
    expect(yield* db.execute(edit)).toEqual([{ removed: [{ b: 3 }] }])
  })))
})

test("a projected dynamic array miss is SQL null and can flow through an edit", async () => {
  const lookup = (index: number) => {
    const source = Query.select({ item: j.get(tuple, j.index(index)) }).pipe(Query.from(ids), Query.as("picked"))
    return Query.select({ removed: agg(j.remove(source.item, j.key("n"))) }).pipe(Query.from(source))
  }
  const miss: Query.ResultRow<ReturnType<typeof lookup>> = { removed: [null] }
  const hit: Query.ResultRow<ReturnType<typeof lookup>> = { removed: [{}] }
  expect(await runPostgres(Pg.Executor.make().execute(lookup(1)))).toEqual([miss])
  expect(await runPostgres(Pg.Executor.make().execute(lookup(0)))).toEqual([hit])
})

test("deep edits retain the original document and the entire path", async () => {
  const doc = j.buildObject({ id: 1, a: { a: { a: { a: { a: { a: { a: { a: false } } } } } } } })
  const key = j.key("a")
  const part = doc.pipe(key, key, key, key, key, key, key, key)
  const query = Query.select({ changed: j.set(part, true), removed: Json.remove(part) })
  const expected: Query.ResultRow<typeof query> = {
    changed: { id: 1, a: { a: { a: { a: { a: { a: { a: { a: true } } } } } } } },
    removed: { id: 1, a: { a: { a: { a: { a: { a: { a: {} } } } } } } }
  }
  expect(await runPostgres(Pg.Executor.make().execute(query))).toEqual([expected])
})

test("coalesce replaces a path miss but preserves a stored null from an unmatched row", async () => {
  const shape = Schema.Struct({ a: Schema.Number, b: Schema.Number })
  const docs = Table.make("fallback_documents", {
    id: Column.int(),
    doc: Pg.Column.jsonb(Schema.Struct({ item: shape }))
  })
  const rows = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("rows"))
  const box = j.buildObject({ doc: docs.doc })
  const fallback = j.buildObject({ a: 0, b: 0 })
  const item = Query.coalesce(j.get(box, j.focus().key("doc").key("item")), fallback)
  const source = Query.select({
    id: rows.id,
    item: j.get(j.buildObject({ item }), j.key("item")),
    doc: Query.coalesce(j.get(box, j.key("doc")), j.buildObject({ item: fallback }))
  }).pipe(Query.from(rows), Query.leftJoin(docs, Query.eq(rows.id, docs.id)), Query.as("projected"))
  // @ts-expect-error the unmatched document is JSON null and coalesce cannot replace it
  j.remove(source.doc, j.key("item"))
  const query = Query.select({
    kinds: agg(j.typeOf(source.doc)).pipe(Aggregate.orderBy(source.id)),
    removed: agg(j.remove(source.item, j.key("a"))).pipe(Aggregate.orderBy(source.id))
  }).pipe(Query.from(source))
  const expected: Query.ResultRow<typeof query> = { kinds: ["object", "null"], removed: [{ b: 3 }, { b: 0 }] }
  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table fallback_documents (id int, doc jsonb) on commit drop")
    yield* sql.unsafe(`insert into fallback_documents values (1, '{"item":{"a":2,"b":3}}')`)
    expect(yield* Pg.Executor.make().execute(query)).toEqual([expected])
  })))
})

test("a conditional edit keeps the selected path paired with its own document", async () => {
  const object = j.buildObject({ active: false })
  const list = j.buildArray(object)
  const choose = (first: boolean) => {
    const item = first ? object : j.get(list, j.index(0))
    const key = j.get(item, j.key("active"))
    return Query.select({ changed: j.set(key, true as const), removed: Json.remove(key) })
  }
  type Row = Query.ResultRow<ReturnType<typeof choose>>
  type Changed = { readonly active: true }
  type Matched = Assert<NonNullable<Row["changed"]> extends Changed | readonly [Changed] ? true : false>
  const single: Row = { changed: { active: true }, removed: {} }
  const array: Row = { changed: [{ active: true }], removed: [{}] }
  expect(await runPostgres(Pg.Executor.make().execute(choose(true)))).toEqual([single])
  expect(await runPostgres(Pg.Executor.make().execute(choose(false)))).toEqual([array])
})

test("paths and edits of projected branches use the encoded JSON while whole-column reads decode", async () => {
  const codec = Schema.fromJsonString(Schema.Struct({ a: Schema.Number }))
  const storedNull = Schema.Null.pipe(Schema.decodeTo(Schema.Struct({ a: Schema.Number }), {
    decode: SchemaGetter.transform(() => ({ a: 0 })),
    encode: SchemaGetter.transform(() => null)
  }))
  const docs = Table.make("encoded_edit_documents", {
    id: Column.int(),
    text: Pg.Column.jsonb(codec),
    obj: Pg.Column.jsonb(Schema.flip(codec)),
    scalar: Pg.Column.jsonb(storedNull)
  })
  const rows = Query.values([{ id: 1 }, { id: 2 }]).pipe(Query.as("rows"))
  const source = Query.select({
    id: rows.id,
    text: Query.coalesce(docs.text, null),
    obj: Query.coalesce(docs.obj, null),
    branch: Query.case().when(Query.eq(rows.id, 1), docs.text).else(null),
    mixedText: Query.coalesce(docs.text, j.buildObject({ a: 3 })),
    mixedObj: Query.coalesce(docs.obj, j.buildObject({ a: 3 })),
    mixedNull: Query.coalesce(docs.scalar, j.buildObject({ a: 3 })),
    window: Query.firstValue(docs.text, { orderBy: [{ value: rows.id }] }),
    scalar: Query.scalar(Query.select({ text: docs.text }))
  }).pipe(Query.from(rows), Query.leftJoin(docs, Query.eq(rows.id, docs.id)), Query.as("projected"))
  const key = j.key("a")
  // @ts-expect-error the projected document is a JSON string in PostgreSQL
  j.remove(source.text, key)
  // @ts-expect-error CASE also returns a JSON string
  j.set(source.branch, key, 1)
  // @ts-expect-error the window preserves the encoded string
  j.insert(source.window, j.key("c"), 1)
  // @ts-expect-error the scalar subquery preserves the encoded string
  j.remove(source.scalar, key)
  const staged = Query.select({
    text: Query.coalesce(source.mixedText, null),
    obj: Query.coalesce(source.mixedObj, null),
    scalar: Query.coalesce(source.mixedNull, null)
  }).pipe(Query.from(source), Query.with("staged"))
  // @ts-expect-error an object fallback cannot make the stored string editable
  j.remove(staged.text, key)
  // @ts-expect-error a second coalesce still cannot replace the stored JSON null
  j.remove(staged.scalar, key)
  // @ts-expect-error a decoded object property is absent on the stored string branch
  source.mixedText.a
  // @ts-expect-error explicit reads also require an object on every branch
  Json.get(staged.text, key)
  const mixed = Query.select({
    changed: agg(j.set(staged.obj, key, 4)),
    property: agg(j.set(staged.obj.a, 5))
  }).pipe(Query.from(staged))
  type Edited = NonNullable<Query.ResultRow<typeof mixed>["changed"]>[number]
  type ObjectOnly = Assert<Edited extends { readonly a: number } ? true : false>
  const read = Query.select({
    text: source.text, obj: source.obj,
    nullable: source.obj.a, property: source.mixedObj.a, explicit: Json.get(source.mixedObj, key)
  }).pipe(Query.from(source), Query.orderBy(source.id))
  type NonNullProperty = Assert<Query.ResultRow<typeof read>["property"] extends number ? true : false>
  const order = Aggregate.orderBy(source.id)
  const edit = Query.select({
    kinds: agg(j.typeOf(source.text)).pipe(order),
    changed: agg(j.set(source.obj, key, 4)).pipe(order)
  }).pipe(Query.from(source))
  const expected: Query.ResultRow<typeof edit> = { kinds: ["string", null], changed: [{ a: 4 }, null] }
  const decoded: Query.ResultRow<typeof read> = {
    text: { a: 2 }, obj: '{"a":2}', nullable: 2, property: 2, explicit: 2
  }
  const fallback: Query.ResultRow<typeof read> = { text: null, obj: null, nullable: null, property: 3, explicit: 3 }
  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table encoded_edit_documents (id int, text jsonb, obj jsonb, scalar jsonb) on commit drop")
    yield* sql.unsafe(`insert into encoded_edit_documents values (1, to_jsonb('{"a":2}'::text), '{"a":2}', 'null')`)
    const db = Pg.Executor.make()
    expect(yield* db.execute(read)).toEqual([decoded, fallback])
    expect(yield* db.execute(edit)).toEqual([expected])
    expect(yield* db.execute(mixed)).toEqual([{
      changed: [{ a: 4 }, { a: 4 }], property: [{ a: 5 }, { a: 5 }]
    }])
  })))
})
