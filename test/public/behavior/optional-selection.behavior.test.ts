import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { pipe } from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"
import { Column, Executor, Projection, Query, Selection, Table, Type } from "#standard"
import * as Pg from "#postgres"
import * as Sq from "#sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const authors = Table.make("authors", { id: Column.int() })
const profiles = Table.make("profiles", {
  id: Column.int(),
  author: Column.int(),
  bio: Column.text().pipe(Column.nullable)
})
const alias = Table.alias(profiles, "matching")
const joined = Query.leftJoin(alias, Query.eq(authors.id, alias.author))
const fields = pipe(alias.columns, Struct.omit(["author"]), Struct.renameKeys({ bio: "description" }))
const optionalProfile = pipe(fields, Selection.optional(alias.id))
const plan = Query.select({ author: authors.id, profile: optionalProfile, sibling: alias.id }).pipe(
  Query.from(authors), joined
)
const present = { author: 1, profile: { id: 0, description: null }, sibling: 0 }
const absent = { author: 2, profile: null, sibling: null }

test("DISTINCT uses a presence bit so nullable fields preserve both absence and equal matches", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec(`
      create table authors(id integer);
      create table profiles(id integer, author integer, bio text);
      insert into authors values (1), (2), (3);
      insert into profiles values (0, 1, null), (7, 3, null);
    `)
    const selected = { description: Query.as(alias.bio, "wire_bio") }
    const optional = Query.select({ profile: Selection.optional(alias.id, selected) }).pipe(
      Query.from(authors), joined, Query.distinct()
    )
    const sql = Sq.Renderer.make().render(optional)
    const rows = sqlite.query<Projection.FlatRow, []>(sql.sql).all()
    const expected = [{ profile: { description: null } }, { profile: null }]
    expect(Projection.compile(optional).decodeRows(sql, rows)).toEqual(expect.arrayContaining(expected))
    expect(rows).toHaveLength(2)
    expect(Executor.remapRows(sql, rows)).toEqual(expect.arrayContaining(expected))

    const ordinary = Query.select({ profile: selected }).pipe(Query.from(authors), joined, Query.distinct())
    const plain = Sq.Renderer.make().render(ordinary)
    const plainRows = sqlite.query<Projection.FlatRow, []>(plain.sql).all()
    expect(Projection.compile(ordinary).decodeRows(plain, plainRows)).toEqual([{ profile: { description: null } }])
  } finally {
    sqlite.close()
  }
})

test("a group narrows only its own children and respects WHERE evidence", () => {
  const accepts = Schema.is(Query.resultSchema(plan))
  expect(accepts(present)).toBe(true)
  expect(accepts(absent)).toBe(true)
  expect(accepts({ ...present, profile: { id: null, description: null } })).toBe(false)
  expect(accepts({ ...present, sibling: null })).toBe(true)
  expect(accepts({ ...absent, author: null })).toBe(false)
  const matched = plan.pipe(Query.where(Query.isNotNull(alias.id)))
  const unmatched = plan.pipe(Query.where(Query.isNull(alias.id)))
  expect(Schema.is(Query.resultSchema(matched))(present)).toBe(true)
  expect(Schema.is(Query.resultSchema(matched))(absent)).toBe(false)
  expect(Schema.is(Query.resultSchema(unmatched))(absent)).toBe(true)
  expect(Schema.is(Query.resultSchema(unmatched))(present)).toBe(false)
  const required = Query.select({ profile: optionalProfile }).pipe(Query.from(alias))
  expect(Schema.is(Query.resultSchema(required))({ profile: null })).toBe(false)
})

test("RETURNING keeps the matched row even if its only selected value is null", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec("create table profiles(id integer, author integer, bio text)")
    const write = Query.insert(profiles, { id: 0, author: 1, bio: null }).pipe(
      Query.returning({ profile: Selection.optional(profiles.id, { bio: profiles.bio }) })
    )
    const sql = Sq.Renderer.make().render(write)
    const rows = sqlite.query<Projection.FlatRow, number[]>(sql.sql).all(...sql.params as number[])
    expect(Projection.compile(write).decodeRows(sql, rows)).toEqual([{ profile: { bio: null } }])
    expect(Schema.is(Query.resultSchema(write))({ profile: null })).toBe(false)
  } finally {
    sqlite.close()
  }
})

test("nested groups collapse independently of alias order and unrelated selected values", () => {
  const child = Selection.optional(profiles.id, { id: Query.as(profiles.id, "child_id") })
  const parent = Selection.optional(alias.id, { source: authors.id, child })
  const nested = Query.select({ parent }).pipe(
    Query.from(authors), joined, Query.leftJoin(profiles, Query.eq(profiles.id, alias.id))
  )
  const compiled = Projection.compile(nested)
  const sql = Pg.Renderer.make().render(nested)
  const reversed = { ...sql, projections: [...sql.projections].reverse() }
  const wire = { parent__$present: true, parent__source: 5, parent__child__$present: false, child_id: null }
  const rows = [wire, { ...wire, parent__$present: false }, { ...wire, parent__child__$present: true, child_id: 8 }]
  const expected = [
    { parent: { source: 5, child: null } },
    { parent: null },
    { parent: { source: 5, child: { id: 8 } } }
  ]
  expect(compiled.decodeRows(reversed, rows)).toEqual(expected)
  expect(Executor.remapRows(reversed, rows)).toEqual(expected)
  const alternate = sql.projections.map(({ path, alias }) => ({ path, alias: `custom_${alias}` }))
  const renamed = Object.fromEntries(Object.entries(wire).map(([key, value]) => [`custom_${key}`, value]))
  expect(compiled.decode({ ...sql, projections: alternate }, renamed)).toEqual(expected[0])
  expect(expected.every(Schema.is(compiled.schema))).toBe(true)
  expect(() => compiled.decode(sql, { ...wire, parent__child__$present: true })).toThrow()
  expect(() => compiled.decode(sql, { ...wire, parent__$present: null })).toThrow()
  const { parent__$present, ...missing } = wire
  try {
    compiled.decodeRows(sql, [wire, missing], { rowOffset: 8 })
    throw new Error("Expected the missing presence bit to fail decoding")
  } catch (error) {
    expect(error).toMatchObject({
      _tag: "RowDecodeError", rowIndex: 9, stage: "schema",
      projection: { path: ["parent", "$present"] }
    })
  }
})

test("a union keeps each arm's presence and predicate correlations", () => {
  const matched = plan.pipe(Query.where(Query.and(Query.eq(authors.id, 1), Query.isNotNull(alias.id))))
  const unmatched = plan.pipe(Query.where(Query.and(Query.eq(authors.id, 2), Query.isNull(alias.id))))
  const union = Query.unionAll(matched, unmatched)
  const compiled = Projection.compile(union)
  const sql = Pg.Renderer.make().render(union)
  const active = { author: 1, profile__$present: true, profile__id: 0, profile__description: null, sibling: 0 }
  const missing = { author: 2, profile__$present: false, profile__id: null, profile__description: null, sibling: null }
  expect(compiled.decodeRows(sql, [active, missing])).toEqual([present, absent])
  expect(() => compiled.decode(sql, { ...missing, author: 1 })).toThrow()
  expect(Schema.is(compiled.schema)({ ...present, author: 2 })).toBe(false)
})

test("derived tables and CTEs expose SQL nullability and hide the presence bit", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec(`
      create table authors(id integer);
      create table profiles(id integer, author integer, bio text);
      insert into authors values (1), (2);
      insert into profiles values (0, 1, null);
    `)
    for (const source of [Query.as(plan, "derived"), plan.pipe(Query.with("cte"))]) {
      expect(Object.keys(source.profile)).toEqual(["id", "description"])
      const rebound = Query.select({ id: source.profile.id }).pipe(Query.from(source), Query.orderBy(source.author))
      const sql = Sq.Renderer.make().render(rebound)
      const rows = sqlite.query<Projection.FlatRow, []>(sql.sql).all()
      expect(Projection.compile(rebound).decodeRows(sql, rows)).toEqual([{ id: 0 }, { id: null }])
      expect(() => Selection.optional(unsafeAny(source.profile.id), { id: authors.id })).toThrow()
    }
  } finally {
    sqlite.close()
  }
})

test("the control field is branded and user data with the same name stays ordinary", () => {
  const fields = { $present: Query.isNotNull(alias.id), id: alias.id }
  const named = Query.select({ user: fields, second: optionalProfile }).pipe(Query.from(authors), joined)
  const sql = Pg.Renderer.make().render(named)
  expect(Projection.compile(named).decode(sql, {
    user__$present: false, user__id: null, second__$present: false, second__id: null, second__description: null
  })).toEqual({ user: { $present: false, id: null }, second: null })

  const ordinary = Query.select({ user: fields }).pipe(Query.from(authors), joined)
  const grouped = Query.select({ user: Selection.optional(alias.id, { id: alias.id }) }).pipe(Query.from(authors), joined)
  expect(() => Query.unionAll(unsafeAny(ordinary), unsafeAny(grouped))).toThrow()
})

test("the witness participates in grouping and projection collision checks", () => {
  const counts = Query.select({ profile: Selection.optional(alias.id, { total: Query.count(authors.id) }) })
    .pipe(Query.from(authors), joined)
  const renderer = Pg.Renderer.make()
  expect(() => renderer.render(unsafeAny(counts))).toThrow("GROUP BY")
  expect(renderer.render(counts.pipe(Query.groupBy(alias.id))).sql).toContain('group by "matching"."id"')
  const duplicate = Selection.optional(alias.id, { key: Query.as(alias.id, "profile__$present") })
  const collision = Query.select(unsafeAny({ profile: duplicate })).pipe(Query.from(alias))
  expect(() => Projection.compile(collision)).toThrow("Duplicate projection alias")
})

test("untyped callers cannot use an unsound witness or group", () => {
  for (const witness of [alias.bio, Query.literal(1), Query.isNotNull(alias.id), Column.int(), Query.column("id", Type.int())]) {
    expect(() => Selection.optional(unsafeAny(witness), fields)).toThrow()
  }
  for (const value of [{}, alias.id, { $present: alias.id }]) {
    expect(() => Selection.optional(alias.id, unsafeAny(value))).toThrow()
  }
  expect(() => Query.select(unsafeAny(optionalProfile))).toThrow()
  const unbound = Query.select({ nested: Selection.optional(alias.id, { owner: authors.id }) }).pipe(Query.from(authors))
  expect(() => Pg.Renderer.make().render(unsafeAny(unbound))).toThrow()
})

test("a missing presence bit is never treated as absence or attributed to an unrelated field", () => {
  const sql = Pg.Renderer.make().render(plan)
  const row = { author: 9, profile__id: null, profile__description: null, sibling: null }
  expect(() => Executor.remapRows(sql, [row])).toThrow("profile__$present")
  expect(() => Executor.remapRows(sql, [{ author: 9 }])).toThrow("profile__$present")
  try {
    Projection.compile(plan).decode(sql, { ...row, profile__$present: true })
    throw new Error("expected failure")
  } catch (error) {
    expect(error).toMatchObject({ _tag: "RowDecodeError", projection: { path: ["profile", "id"] } })
  }
})

test("present JSON null goes through its codec while an absent join remains SQL NULL", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec(`
      create table authors(id integer);
      create table payloads(id integer, data json);
      insert into authors values (1), (2);
      insert into payloads values (1, 'null');
    `)
    const payloads = Table.make("payloads", { id: Column.int(), data: Column.json(Schema.OptionFromNullOr(Schema.String)) })
    const query = Query.select({ group: Selection.optional(payloads.id, { data: payloads.data }) }).pipe(
      Query.from(authors), Query.leftJoin(payloads, Query.eq(authors.id, payloads.id)), Query.orderBy(authors.id)
    )
    const sql = Sq.Renderer.make().render(query)
    const rows = sqlite.query<Projection.FlatRow, []>(sql.sql).all()
    const expected = [{ group: { data: Option.none() } }, { group: null }]
    expect(Projection.compile(query).decodeRows(sql, rows)).toEqual(expected)
    const pg = Pg.Renderer.make().render(query)
    expect(Projection.compile(query).decode(pg, { group__$present: true, group__data: null })).toEqual(expected[0])
    const matched = query.pipe(Query.where(Query.isNotNull(payloads.id)))
    const missing = query.pipe(Query.where(Query.isNull(payloads.id)))
    for (const both of [Query.unionAll(query, query), Query.unionAll(missing, matched)]) {
      const compiled = Projection.compile(both)
      expect(compiled.decodeRows(Sq.Renderer.make().render(both), rows)).toEqual(expected)
    }
  } finally {
    sqlite.close()
  }
})
