import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Aggregate, Column, Json, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"

const parents = Table.make("qb_path_parents", { id: Column.int(), label: Column.text() })
const children = Table.make("qb_path_children", {
  id: Column.int(),
  value: Pg.Column.jsonb(Schema.NullOr(Schema.String)).pipe(Column.nullable)
})

test("nested JSON object keys keep all digits and the sign of zero", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const docs = Table.make("qb_path_docs", {
      doc: Pg.Column.jsonb(Schema.Struct({ entries: Schema.Record(Schema.String, Schema.String) }))
    })
    yield* sql.unsafe("create temporary table qb_path_docs (doc jsonb) on commit drop")
    yield* sql.unsafe(`insert into qb_path_docs values
      ('{"entries":{"9007199254740993":"exact","9007199254740992":"rounded","-0":"negative","0":"zero"}}')`)
    const query = Query.select({
      large: docs.doc.entries["9007199254740993"]!, negative: docs.doc.entries["-0"]!, zero: docs.doc.entries["0"]!
    }).pipe(Query.from(docs))
    expect(yield* Pg.Executor.make().execute(query)).toEqual([{ large: "exact", negative: "negative", zero: "zero" }])
  })))))

test("numeric object aggregate keys remain text and JSON arrays retain integer indexes", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_path_parents (id int, label text) on commit drop")
    yield* sql.unsafe("insert into qb_path_parents values (1, 'A'), (2, 'B')")
    const order = Aggregate.orderBy(parents.id)
    const json = Pg.Function.jsonObjectAgg(parents.id, parents.label)
    const jsonb = Pg.Function.jsonbObjectAgg(parents.id, parents.label).pipe(order)
    const branch = Query.case().when(Query.eq(Query.count(parents.id), 2), json).else(json)
    const query = Query.select({
      json: json["1"]!, jsonb: jsonb["2"]!, explicit: Pg.Jsonb.get(jsonb, Pg.Jsonb.key("2")),
      merged: Pg.Jsonb.merge(jsonb, {})["1"]!, concatenated: Pg.Jsonb.concat({}, jsonb)["2"]!,
      converted: Pg.Jsonb.toJsonb(json)["1"]!, reversed: Json.toJson(jsonb)["2"]!,
      branch: Pg.Jsonb.toJsonb(branch)["1"]!, fallback: Pg.Jsonb.toJsonb(Query.coalesce(json, json))["2"]!,
      window: Pg.Jsonb.toJsonb(Query.firstValue(json, { orderBy: [{ value: Query.count(parents.id) }] }))["2"]!,
      list: Pg.Jsonb.merge(Pg.Function.jsonbAgg(parents.label).pipe(order), [])[0]!,
      absent: jsonb["0"]!, array: Pg.Function.jsonAgg(parents.label).pipe(order)[1]!,
      first: Pg.Function.jsonbAgg(parents.label).pipe(order)[0]!
    }).pipe(Query.from(parents))
    const db = Pg.Executor.make()
    expect(yield* db.execute(query)).toEqual([{
      json: "A", jsonb: "B", explicit: "B", merged: "A", concatenated: "B",
      converted: "A", reversed: "B", branch: "A", fallback: "B", window: "B",
      list: "A", absent: null, array: "B", first: "A"
    }])
    const indexed = Query.select({ jsonb }).pipe(Query.from(parents), Query.with("indexed"))
    expect(yield* db.execute(Query.select({ first: indexed.jsonb["1"]! }).pipe(Query.from(indexed))))
      .toEqual([{ first: "A" }])
  })))))

test("JSON conversions and offset windows retain null fields from unmatched rows", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_path_children (id int) on commit drop")
    yield* sql.unsafe("create temporary table qb_path_parents (id int) on commit drop")
    yield* sql.unsafe("insert into qb_path_parents values (1), (2), (3)")
    yield* sql.unsafe("insert into qb_path_children values (1), (3)")
    const item = Pg.Jsonb.buildObject({ id: children.id })
    const order = Aggregate.orderBy(parents.id)
    const converted = Pg.Jsonb.toJsonb(Pg.Function.jsonAgg(item).pipe(order))
    const arrays = Query.select({
      converted, element: converted[1]!,
      reversed: Json.toJson(Pg.Function.jsonbAgg(item).pipe(order))[1]!,
      native: Pg.Jsonb.toJsonb(Pg.Function.arrayAgg(item).pipe(order))[1]!
    }).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)))
    const db = Pg.Executor.make()
    expect<unknown>(yield* db.execute(arrays)).toEqual([{
      converted: [{ id: 1 }, { id: null }, { id: 3 }], element: { id: null },
      reversed: { id: null }, native: { id: null }
    }])
    const spec = { orderBy: [{ value: parents.id }] } as const
    const windows = Query.select({
      lag: Query.lag(item, { spec }),
      lead: Json.toJson(Query.lead(item, { spec }))
    }).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)), Query.orderBy(parents.id))
    expect<unknown>(yield* db.execute(windows)).toEqual([
      { lag: null, lead: { id: null } }, { lag: { id: 1 }, lead: { id: 3 } }, { lag: { id: null }, lead: null }
    ])
  })))))

test("COALESCE replaces only SQL NULL and JSON paths preserve outer-joined null fields", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_path_children (id int, value jsonb) on commit drop")
    yield* sql.unsafe("create temporary table qb_path_parents (id int) on commit drop")
    yield* sql.unsafe("insert into qb_path_parents values (1), (2), (3)")
    yield* sql.unsafe("insert into qb_path_children values (1, 'null'::jsonb), (2, null)")
    const order = Aggregate.orderBy(parents.id)
    const value = Query.coalesce(children.value, Pg.Jsonb.buildArray())
    const item = Pg.Jsonb.buildObject({ id: children.id })
    const branch = Query.case().when(Query.eq(parents.id, 1), item).else(item)
    const collection = Pg.Function.jsonbAgg(item).pipe(order)
    const root = Query.case().when(Query.eq(Query.count(parents.id), 3), collection).else(collection)
    const field = Query.coalesce(Pg.Jsonb.get(item, Pg.Jsonb.key("id")), Pg.Jsonb.buildArray())
    const query = Query.select({
      json: Pg.Function.jsonAgg(value).pipe(order), jsonb: Pg.Function.jsonbAgg(value).pipe(order),
      native: Pg.Function.arrayAgg(value).pipe(order),
      missing: collection[2]!,
      branch: Pg.Function.jsonbAgg(branch).pipe(order)[2]!,
      root: Pg.Jsonb.get(root, Pg.Jsonb.index(2)),
      merged: Pg.Function.jsonbAgg(Pg.Jsonb.merge(item, {})).pipe(order)[2]!,
      fields: Pg.Function.jsonbAgg(field).pipe(order),
      byId: Pg.Function.jsonObjectAgg(parents.id, item)["3"]!
    }).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)))
    const rows = yield* Pg.Executor.make().execute(query)
    expect<unknown>(rows).toEqual([{
      json: [null, [], []], jsonb: [null, [], []], native: [null, [], []],
      branch: { id: null }, root: { id: null }, merged: { id: null }, fields: [1, 2, null],
      missing: { id: null }, byId: { id: null }
    }])
    expect(rows.every(Schema.is(Query.resultSchema(query)))).toBe(true)
    const nested = Query.select({
      value: Query.coalesce(Query.coalesce(children.value, null), Pg.Jsonb.buildArray())
    }).pipe(Query.from(children), Query.orderBy(children.id))
    expect<unknown>(yield* Pg.Executor.make().execute(nested)).toEqual([{ value: null }, { value: [] }])
    const first = Query.firstValue(Pg.Jsonb.buildObject({ child: item }), { orderBy: [{ value: parents.id }] })
    const window = Query.select({ child: Pg.Jsonb.get(first, Pg.Jsonb.key("child")) }).pipe(
      Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)), Query.where(Query.eq(parents.id, 3))
    )
    expect(yield* Pg.Executor.make().execute(window)).toEqual([{ child: { id: null } }])
  })))))

test("JSON edits carry unmatched rows and wrapping a native array from a CTE keeps encoded fields", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const docs = Table.make("qb_path_docs", {
      id: Column.int(),
      value: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }).pipe(Schema.encodeKeys({ count: "price" })))
    })
    yield* sql.unsafe("create temporary table qb_path_docs (id int, value jsonb) on commit drop")
    yield* sql.unsafe("create temporary table qb_path_parents (id int) on commit drop")
    yield* sql.unsafe("insert into qb_path_parents values (1), (2)")
    yield* sql.unsafe(`insert into qb_path_docs values (1, '{"price":"5"}')`)
    const item = Pg.Jsonb.buildObject({ id: docs.id, parent: parents.id })
    const order = Aggregate.orderBy(parents.id)
    const edits = Query.select({
      set: Pg.Function.jsonbAgg(Pg.Jsonb.set(item, Pg.Jsonb.key("parent"), 44)).pipe(order)[1]!,
      inserted: Pg.Function.jsonbAgg(Pg.Jsonb.insert(item, Pg.Jsonb.key("child"), item)).pipe(order)[1]!,
      deleted: Pg.Function.jsonbAgg(Pg.Jsonb.delete(item, Pg.Jsonb.key("parent"))).pipe(order)[1]!,
      stripped: Pg.Function.jsonbAgg(Pg.Jsonb.stripNulls(item)).pipe(order)[1]!
    }).pipe(Query.from(parents), Query.leftJoin(docs, Query.eq(docs.id, parents.id)))
    const db = Pg.Executor.make()
    expect<unknown>(yield* db.execute(edits)).toEqual([{
      set: { id: null, parent: 44 }, inserted: { id: null, parent: 2, child: { id: null, parent: 2 } },
      deleted: { id: null }, stripped: { parent: 2 }
    }])
    const group = Query.select({ docs: Pg.Function.arrayAgg(docs.value).pipe(order) })
      .pipe(Query.from(parents), Query.leftJoin(docs, Query.eq(docs.id, parents.id)), Query.with("grouped"))
    const report = Query.select({ direct: group.docs, stored: Pg.Jsonb.buildObject({ docs: group.docs }) })
      .pipe(Query.from(group))
    expect<unknown>(yield* db.execute(report)).toEqual([{
      direct: [{ count: 5 }, null], stored: { docs: [{ price: "5" }, null] }
    }])
  })))))
