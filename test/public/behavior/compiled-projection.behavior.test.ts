import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import { Column, Function as F, Json, Projection, Query as Q, Table } from "#standard"
import * as Pg from "#postgres"
import * as Sq from "#sqlite"

const payload = Schema.Struct({ count: Schema.NumberFromString }).pipe(
  Schema.encodeKeys({ count: "stored_count" })
)
const users = Table.make("authors", { id: Column.int() })
const posts = Table.make("posts", {
  id: Column.int(),
  status: Column.text().pipe(Column.exactStringEquality),
  payload: Column.json(payload)
})
const query = Q.select({
  id: Q.as(users.id, "author_id"),
  item: { data: posts.payload, stored: posts.payload.stored_count },
  missing: Q.isNull(posts.id)
}).pipe(Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id)))
const rendered = Pg.Renderer.make().render(query)
const driverRow = { author_id: 1, item__data: { stored_count: "42" }, item__stored: "42", missing: false }
const result = { id: 1, item: { data: { count: 42 }, stored: "42" }, missing: false }

test("compiled metadata and application schema preserve SQL aliases, nested paths and codecs", () => {
  const compiled = Projection.compile(query)
  expect(Projection.compile(query)).toBe(compiled)
  expect(Q.resultSchema(query)).toBe(compiled.schema)
  expect(compiled.columns.map(({ alias, path, nullability }) => ({ alias, path, nullability }))).toEqual([
    { alias: "author_id", path: ["id"], nullability: "never" },
    { alias: "item__data", path: ["item", "data"], nullability: "maybe" },
    { alias: "item__stored", path: ["item", "stored"], nullability: "maybe" },
    { alias: "missing", path: ["missing"], nullability: "never" }
  ])
  expect(compiled.columns[1]?.origin).toEqual({ kind: "column", tableName: "posts", columnName: "payload" })
  expect(compiled.columns[1]?.dependencies).toEqual(["posts"])
  expect(compiled.columns[3]?.origin).toEqual({ kind: "expression", operation: "isNull" })
  const decoded = compiled.decode(rendered, driverRow)
  expect(decoded).toEqual(result)
  expect(Schema.decodeUnknownSync(compiled.schema)(decoded)).toEqual(result)
  const accepts = Schema.is(compiled.schema)
  expect(accepts({ ...result, item: { data: driverRow.item__data, stored: "42" } })).toBe(false)
  expect(accepts({ ...result, item: { data: result.item.data, stored: 42 } })).toBe(false)
  expect(accepts({ ...result, item: { stored: "42" } })).toBe(false)
  expect(accepts({ ...result, item: { data: null, stored: null }, missing: true })).toBe(true)
  expect(accepts({ ...result, id: null })).toBe(false)
})

test("one projection decodes real SQLite rows, then PostgreSQL representations independently", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec(`
      create table authors (id integer);
      create table posts (id integer, status text, payload text);
      insert into authors values (1), (2);
      insert into posts values (1, 'open', '{"stored_count":"42"}');
    `)
    const sqliteQuery = Sq.Renderer.make().render(query)
    const rows = sqlite.query<Projection.FlatRow, string[]>(sqliteQuery.sql).all(...sqliteQuery.params.map(String))
    const compiled = Projection.compile(query)
    expect(compiled.decodeRows(sqliteQuery, rows)).toEqual([
      result,
      { id: 2, item: { data: null, stored: null }, missing: true }
    ])
    expect(compiled.decode(rendered, driverRow)).toEqual(result)
  } finally {
    sqlite.close()
  }
})

test("rebound CTEs preserve null-extended sources, stored paths and filtered nullability", () => {
  const nested = Q.select({ author: users.id, post: { id: posts.id, payload: posts.payload } }).pipe(
    Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id)), Q.with("nested")
  )
  const read = Q.select({ id: nested.post.id, qty: nested.post.payload.stored_count }).pipe(Q.from(nested))
  const compiled = Projection.compile(read)
  expect(compiled.decode(Pg.Renderer.make().render(read), { id: null, qty: null })).toEqual({ id: null, qty: null })
  expect(Schema.is(compiled.schema)({ id: 1, qty: "42" })).toBe(true)
  expect(Schema.is(compiled.schema)({ id: 1, qty: 42 })).toBe(false)
  const present = read.pipe(Q.where(Q.isNotNull(nested.post.id)))
  expect(Schema.is(Q.resultSchema(present))({ id: null, qty: null })).toBe(false)
  const missing = query.pipe(Q.where(Q.isNull(posts.id)))
  const row = Projection.compile(missing).decode(Pg.Renderer.make().render(missing), {
    author_id: 2, item__data: null, item__stored: null, missing: true
  })
  expect(Schema.is(Q.resultSchema(missing))(row)).toBe(true)
  expect(Schema.is(Q.resultSchema(missing))(result)).toBe(false)
})

test("predicate facts narrow literals, CASE branches and JSON discriminants", () => {
  const filtered = Q.select({
    status: posts.status,
    rank: Q.case().when(Q.eq(posts.status, "open"), 1).else(2)
  }).pipe(Q.from(posts), Q.where(Q.eq(posts.status, "open")))
  const accepts = Schema.is(Q.resultSchema(filtered))
  expect(accepts({ status: "open", rank: 1 })).toBe(true)
  expect(accepts({ status: "closed", rank: 1 })).toBe(false)
  expect(accepts({ status: "open", rank: 2 })).toBe(false)
  const cte = filtered.pipe(Q.with("open_posts"))
  const read = Q.select({ status: Q.as(cte.status, "sql_status") }).pipe(Q.from(cte))
  expect(Schema.is(Q.resultSchema(read))({ status: "closed" })).toBe(false)

  const events = Table.make("events", {
    payload: Column.json(Schema.Union([
      Schema.Struct({ kind: Schema.Literal("created"), actor: Schema.String }),
      Schema.Struct({ kind: Schema.Literal("deleted"), reason: Schema.String })
    ])).pipe(Column.exactStringEquality)
  })
  const kind = events.payload.kind.pipe(Json.text)
  const created = Q.select({ data: events.payload, kind }).pipe(Q.from(events), Q.where(Q.eq(kind, "created")))
  const check = Schema.is(Q.resultSchema(created))
  expect(check({ data: { kind: "created", actor: "Ada" }, kind: "created" })).toBe(true)
  expect(check({ data: { kind: "deleted", reason: "spam" }, kind: "created" })).toBe(false)
  expect(check({ data: { kind: "created", actor: "Ada" }, kind: "deleted" })).toBe(false)
})

test("a case branch can rule out null, and JSON filters compare the stored discriminator", () => {
  const events = Table.make("renamed_events", {
    title: Column.text().pipe(Column.nullable),
    data: Column.json(Schema.Struct({ category: Schema.String }).pipe(
      Schema.encodeKeys({ category: "stored_kind" })
    )).pipe(Column.exactStringEquality)
  })
  const filtered = Q.select({
    label: Q.case().when(Q.isNotNull(events.title), events.title).else("missing"),
    payload: events.data
  }).pipe(Q.from(events), Q.where(Q.eq(events.data.stored_kind.pipe(Json.text), "open")))
  const check = Schema.is(Q.resultSchema(filtered))
  expect(check({ label: "title", payload: { category: "open" } })).toBe(true)
  expect(check({ label: null, payload: { category: "open" } })).toBe(false)
  expect(check({ label: "title", payload: { category: "closed" } })).toBe(false)
})

test("CASE keeps optional join values and SQL UNKNOWN fallthrough through a CTE", () => {
  const choose = Q.case().when(Q.eq(users.id, 1), posts.id).else(users.id)
  const source = Q.select({
    id: users.id,
    chosen: choose,
    fallback: Q.case().when(Q.eq(posts.id, 1), 99).else(posts.id),
    present: Q.case().when(Q.isNotNull(posts.id), posts.id).else(0),
    nested: Json.buildObject({ chosen: choose }),
    label: Q.case().when(Q.gt(users.id, 1), "large").else("small")
  }).pipe(
    Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id)),
    Q.where(Q.isNotNull(users.id)), Q.with("results")
  )
  const read = Q.select(source.columns).pipe(Q.from(source), Q.orderBy(source.id))
  const projection = Projection.compile(read)
  expect(projection.columns.map(c => c.nullability)).toEqual(["never", "maybe", "maybe", "never", "never", "never"])
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec(`
      create table authors(id int);
      create table posts(id int);
      insert into authors values(1),(2);
      insert into posts values(2);
    `)
    const statement = Sq.Renderer.make().render(read)
    const rows = sqlite.query<Projection.FlatRow, Array<string | number>>(statement.sql)
      .all(...statement.params as (string | number)[])
    const decoded = projection.decodeRows(statement, rows)
    expect(decoded).toEqual([
      { id: 1, chosen: null, fallback: null, present: 0, nested: { chosen: null }, label: "small" },
      { id: 2, chosen: 2, fallback: 2, present: 2, nested: { chosen: 2 }, label: "large" }
    ])
    expect(decoded.every(Schema.is(projection.schema))).toBe(true)
  } finally {
    sqlite.close()
  }
})

test("negated comparisons and null-safe comparisons retain distinct SQL null semantics", () => {
  const query = Q.select({ id: users.id, child: posts.id }).pipe(
    Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id)),
    Q.where(Q.not(Q.gt(users.id, 2))), Q.where(Q.isDistinctFrom(posts.id, 3)), Q.orderBy(users.id)
  )
  const projection = Projection.compile(query)
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec(`
      create table authors(id int);
      create table posts(id int);
      insert into authors values(1),(2),(3);
      insert into posts values(2);
    `)
    const statement = Sq.Renderer.make().render(query)
    const rows = sqlite.query<Projection.FlatRow, number[]>(statement.sql).all(...statement.params as number[])
    const decoded = projection.decodeRows(statement, rows)
    expect(decoded).toEqual([{ id: 1, child: null }, { id: 2, child: 2 }])
    expect(decoded.every(Schema.is(projection.schema))).toBe(true)
    const narrowed = query.pipe(Q.where(Q.not(Q.gt(posts.id, 2))))
    expect(Schema.is(Q.resultSchema(narrowed))({ id: 1, child: null })).toBe(false)
  } finally {
    sqlite.close()
  }
})

test("scalar subqueries own their CASE assumptions and may count a missing outer source", () => {
  const label = Q.select({ label: Q.case().when(Q.eq(users.id, 2), "two").else("one") }).pipe(
    Q.from(users), Q.where(Q.eq(users.id, 2)), Q.limit(1)
  )
  const count = Q.select({ n: F.count(users.id) }).pipe(Q.from(users), Q.where(Q.eq(users.id, posts.id)))
  const read = Q.select({ label: Q.scalar(label), total: Q.scalar(count) }).pipe(
    Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id)),
    Q.where(Q.and(Q.eq(users.id, 1), Q.isNull(posts.id)))
  )
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec("create table authors(id int); create table posts(id int); insert into authors values(1),(2)")
    const statement = Sq.Renderer.make().render(read)
    const rows = sqlite.query<Projection.FlatRow, Array<string | number>>(statement.sql)
      .all(...statement.params as (number | string)[])
    const projection = Projection.compile(read)
    const result = projection.decodeRows(statement, rows)
    expect(result).toEqual([{ label: "two", total: "0" }])
    expect(result.every(Schema.is(projection.schema))).toBe(true)
    expect(Schema.is(projection.schema)({ label: "one", total: "0" })).toBe(false)
    expect(Schema.is(projection.schema)({ label: null, total: "0" })).toBe(true)
  } finally {
    sqlite.close()
  }
})

test("failed encoded scalar checks cannot fall back to an overlapping decoded string", () => {
  const tagged = Schema.String.check(Schema.isPattern(/^tag:/)).pipe(Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform(value => value.slice(4)),
    encode: SchemaGetter.transform(value => "tag:" + value)
  }))
  const tags = Table.make("tags", { label: Column.text().pipe(Column.schema(tagged)) })
  const read = Q.select({ label: tags.label }).pipe(Q.from(tags))
  const projection = Projection.compile(read)
  const statement = Pg.Renderer.make().render(read)
  expect(projection.decode(statement, { label: "tag:ok" })).toEqual({ label: "ok" })
  expect(() => projection.decode(statement, { label: "bad" })).toThrow()
  const valueMappings = { text: { fromDriver: () => "decoded" } }
  expect(projection.decode(statement, { label: "raw" }, { valueMappings })).toEqual({ label: "decoded" })
})

test("a decoded result cannot recover the spelling of a transformed SQL discriminator", () => {
  const docs = Table.make("amounts", {
    data: Column.json(Schema.Struct({ amount: Schema.NumberFromString, kind: Schema.String })).pipe(Column.exactStringEquality)
  })
  const filtered = Q.select({ data: docs.data }).pipe(
    Q.from(docs),
    Q.where(Q.eq(docs.data.amount.pipe(Json.text), "0042")),
    Q.where(Q.eq(docs.data.kind.pipe(Json.text), "paid"))
  )
  const projection = Projection.compile(filtered)
  const decoded = projection.decode(Pg.Renderer.make().render(filtered), { data: { amount: "0042", kind: "paid" } })
  expect(decoded).toEqual({ data: { amount: 42, kind: "paid" } })
  expect(Schema.is(projection.schema)(decoded)).toBe(true)
  expect(Schema.is(projection.schema)({ data: { amount: 42, kind: "unpaid" } })).toBe(false)

  const renamed = Q.select({ data: posts.payload }).pipe(
    Q.from(posts), Q.where(Q.eq(posts.payload.stored_count.pipe(Json.text), "0042"))
  )
  const result = Projection.compile(renamed)
  const row = result.decode(Pg.Renderer.make().render(renamed), { data: { stored_count: "0042" } })
  expect(row).toEqual({ data: { count: 42 } })
  expect(Schema.is(result.schema)(row)).toBe(true)
})

test("a transformed sibling leaves a renamed string discriminator intact", () => {
  const events = Table.make("mixed", {
    data: Column.json(Schema.Struct({ category: Schema.String, count: Schema.NumberFromString }).pipe(
      Schema.encodeKeys({ category: "stored_kind", count: "stored_count" })
    )).pipe(Column.exactStringEquality)
  })
  const filtered = Q.select({ data: events.data }).pipe(
    Q.from(events),
    Q.where(Q.eq(events.data.stored_kind.pipe(Json.text), "open")),
    Q.where(Q.eq(events.data.stored_count.pipe(Json.text), "0042"))
  )
  const check = Schema.is(Q.resultSchema(filtered))
  expect(check({ data: { category: "open", count: 42 } })).toBe(true)
  expect(check({ data: { category: "closed", count: 42 } })).toBe(false)
})

test("overlapping stored and decoded shapes run a raw transform exactly once", () => {
  let calls = 0
  const trimmed = Schema.String.pipe(Schema.decode({
    decode: SchemaGetter.transform((value) => { calls++; return value.trim() }),
    encode: SchemaGetter.transform((value) => value)
  }))
  const entries = Table.make("labels", { tags: Column.json(Schema.Struct({ label: trimmed })) })
  const select = Q.select({ tags: entries.tags }).pipe(Q.from(entries))
  const projection = Projection.compile(select)
  const statement = Pg.Renderer.make().render(select)
  const decoded = projection.decode(statement, { tags: { label: "  a  " } })
  expect(decoded).toEqual({ tags: { label: "a" } })
  expect(Schema.decodeUnknownSync(projection.schema)(decoded)).toEqual(decoded)
  expect(projection.decode(statement, decoded, { driverMode: "normalized" })).toEqual(decoded)
  expect(calls).toBe(1)
})

test("invocation-local aliases, parameters and absolute row indices reach nested schema errors", () => {
  const compiled = Projection.compile(query)
  const invocation = {
    ...rendered,
    sql: "select ...",
    params: ["second"],
    projections: rendered.projections.map((value) =>
      value.alias === "item__data" ? { ...value, alias: "payload_alias" } : value
    ).reverse()
  }
  const valid = { ...driverRow, payload_alias: driverRow.item__data }
  const invalid = { ...driverRow, payload_alias: { stored_count: false } }
  try {
    compiled.decodeRows(invocation, [valid, invalid], { rowOffset: 25 })
    throw new Error("Expected a decode failure")
  } catch (error) {
    expect(error).toMatchObject({
      _tag: "RowDecodeError",
      query: { sql: invocation.sql, params: invocation.params },
      rowIndex: 26,
      projection: { path: ["item", "data"], alias: "payload_alias" },
      schemaError: { paths: [["item", "data", "stored_count"]] }
    })
  }
  expect(compiled.decode(rendered, driverRow)).toEqual(result)
  expect(() => compiled.decode(rendered, {})).toThrow()
  expect(() => compiled.decodeRows({ ...rendered, projections: [] }, [])).toThrow("count")
  const duplicate = rendered.projections.map((value) => ({ ...value, alias: "same" }))
  expect(() => compiled.decodeRows({ ...rendered, projections: duplicate }, [])).toThrow("Duplicate projection alias")
  const changed = rendered.projections.map((p, i) => i === 0 ? { ...p, path: ["unknown"] } : p)
  expect(() => compiled.decodeRows({ ...rendered, projections: changed }, [])).toThrow("does not exist")
})

test("empty writes, RETURNING and aggregate expressions expose corresponding projections", () => {
  const statement = Q.update(posts, { status: "closed" })
  expect(Projection.compile(statement).columns).toEqual([])
  const returning = statement.pipe(Q.returning({ item: { payload: posts.payload } }))
  const decoded = Projection.compile(returning).decode(Pg.Renderer.make().render(returning), {
    item__payload: { stored_count: "12" }
  })
  expect(decoded).toEqual({ item: { payload: { count: 12 } } })
  expect(Schema.is(Q.resultSchema(returning))(decoded)).toBe(true)
  const count = Q.select({ count: F.count(posts.id), authors: F.count(users.id) }).pipe(
    Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id))
  )
  expect(Projection.compile(count).columns[0]?.nullability).toBe("never")
  expect(Schema.is(Q.resultSchema(count))({ count: null })).toBe(false)
})

test("reserved source names remain selectable through columns without replacing metadata", () => {
  const seed = Q.values([{
    id: 1, name: "Alice", kind: "profile", columns: "field", rows: "row", required: "yes"
  }]).pipe(Q.as("seed"))
  expect(seed.name).toBe("seed")
  expect(seed.kind).toBe("values")
  expect(seed.rows).toHaveLength(1)
  expect(seed.id).toBe(seed.columns.id)
  const query = Q.select({
    id: seed.id,
    name: seed.columns.name,
    kind: seed.columns.kind,
    columns: seed.columns.columns,
    rows: seed.columns.rows,
    required: seed.required
  }).pipe(Q.from(seed))
  const cte = query.pipe(Q.with("people"))
  const derived = Q.as(query, "derived_people")
  expect(derived.name).toBe("derived_people")
  expect(derived.kind).toBe("derived")
  expect(derived.columns.name).toBeDefined()
  expect(cte.name).toBe("people")
  expect(cte.kind).toBe("cte")
  expect(cte.id).toBe(cte.columns.id)
  const read = Q.select({ id: cte.id, name: cte.columns.name, kind: cte.columns.kind, columns: cte.columns.columns })
    .pipe(Q.from(cte))
  const statement = Sq.Renderer.make().render(read)
  const sqlite = new Database(":memory:")
  try {
    const rows = sqlite.query<Projection.FlatRow, Array<string | number>>(statement.sql)
      .all(...statement.params as (string | number)[])
    expect(Projection.compile(read).decodeRows(statement, rows)).toEqual([
      { id: 1, name: "Alice", kind: "profile", columns: "field" }
    ])
  } finally {
    sqlite.close()
  }

  const arrays = Q.unnest({ name: ["Alice"], kind: ["profile"], columns: ["field"], arrays: [1] }, "array_rows")
  expect(arrays.name).toBe("array_rows")
  expect(arrays.kind).toBe("unnest")
  expect(arrays.arrays.name).toHaveLength(1)
  const fromArrays = Q.select({ name: arrays.columns.name, n: arrays.columns.arrays }).pipe(Q.from(arrays))
  expect(Pg.Renderer.make().render(fromArrays).sql).toContain('"array_rows"."name"')
})

test("set operands preserve null-extension and whole-row predicate correlations", () => {
  const combined = Q.unionAll(query, query)
  const projection = Projection.compile(combined)
  const absent = { author_id: 2, item__data: null, item__stored: null, missing: true }
  const row = projection.decode(Pg.Renderer.make().render(combined), absent)
  expect(Schema.is(projection.schema)(row)).toBe(true)
  expect(projection.columns[1]?.nullability).toBe("maybe")

  const base = Q.select({ status: posts.status, id: posts.id }).pipe(Q.from(posts))
  const first = base.pipe(Q.where(Q.and(Q.eq(posts.status, "open"), Q.eq(posts.id, 1))))
  const second = base.pipe(Q.where(Q.and(Q.eq(posts.status, "closed"), Q.eq(posts.id, 2))))
  const union = Q.unionAll(first, second)
  const accepts = Schema.is(Q.resultSchema(union))
  const compiled = Projection.compile(union)
  const rendered = Pg.Renderer.make().render(union)
  expect(compiled.decode(rendered, { status: "open", id: 1 })).toEqual({ status: "open", id: 1 })
  expect(() => compiled.decode(rendered, { status: "open", id: 2 })).toThrow()
  expect(() => Projection.compile(first).decode(Pg.Renderer.make().render(first), { status: "closed", id: 1 })).toThrow()
  expect(accepts({ status: "open", id: 1 })).toBe(true)
  expect(accepts({ status: "closed", id: 2 })).toBe(true)
  expect(accepts({ status: "open", id: 2 })).toBe(false)
  const difference = Q.except(first, second)
  expect(Schema.is(Q.resultSchema(difference))({ status: "closed", id: 2 })).toBe(false)
  const swapped = Q.select({ id: posts.id, status: posts.status }).pipe(Q.from(posts))
  const reordered = Q.unionAll(base, swapped)
  expect(Pg.Renderer.make().render(reordered).sql).toContain('union all (select "posts"."status" as "status", "posts"."id" as "id"')
  expect(Projection.compile(reordered).columns.map(c => c.dbType.kind)).toEqual(["text", "int"])
})

test("JSON constructors preserve the container and null-extend only fields from missing joins", () => {
  const read = Q.select({
    data: Json.buildObject({ parent: users.id, child: posts.id, pair: Json.buildArray(users.id, posts.id) })
  }).pipe(Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id)))
  const projection = Projection.compile(read)
  expect(projection.columns[0]?.nullability).toBe("never")
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec(`
      create table authors (id integer);
      create table posts (id integer);
      insert into authors values (1), (2);
      insert into posts values (1);
    `)
    const statement = Sq.Renderer.make().render(read)
    const rows = sqlite.query<Projection.FlatRow, string[]>(statement.sql).all(...statement.params.map(String))
    const decoded = projection.decodeRows(statement, rows)
    expect(decoded).toEqual([
      { data: { parent: 1, child: 1, pair: [1, 1] } },
      { data: { parent: 2, child: null, pair: [2, null] } }
    ])
    expect(decoded.every(Schema.is(projection.schema))).toBe(true)
    expect(Schema.is(projection.schema)({ data: null })).toBe(false)
    expect(Schema.is(projection.schema)({ data: { parent: null, child: null, pair: [2, null] } })).toBe(false)
  } finally {
    sqlite.close()
  }
})
