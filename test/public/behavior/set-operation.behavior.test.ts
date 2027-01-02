import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import * as Schema from "effect/Schema"
import { Column, Projection, Query as Q, Selection, Table } from "#standard"
import * as Pg from "#postgres"
import * as Sq from "#sqlite"
import { unsafeNever } from "../../helpers/unsafe.ts"

const authors = Table.make("authors", { id: Column.int() })
const profiles = Table.make("profiles", {
  id: Column.int(), author: Column.int(), bio: Column.text().pipe(Column.nullable)
})
const join = Q.leftJoin(profiles, Q.eq(authors.id, profiles.author))
const matched = Q.select({
  author: authors.id,
  profile: Selection.optional(profiles.id, { id: profiles.id, description: profiles.bio })
}).pipe(Q.from(authors), join, Q.where(Q.and(Q.eq(authors.id, 1), Q.isNotNull(profiles.id))))
const missing = Q.select({
  profile: Selection.optional(profiles.id, { description: profiles.bio, id: profiles.id }),
  author: authors.id
}).pipe(Q.from(authors), join, Q.where(Q.and(Q.eq(authors.id, 2), Q.isNull(profiles.id))))

test("reordering nested paths moves hidden presence columns and preserves the whole row schema", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec("create table authors(id integer); insert into authors values (1), (2)")
    sqlite.exec("create table profiles(id integer, author integer, bio text); insert into profiles values (0, 1, null)")
    const renderer = Sq.Renderer.make()
    const original = renderer.render(matched)
    const plan = Q.unionAll(missing, matched)
    const sql = renderer.render(plan)
    const rows = sqlite.query<Projection.FlatRow, number[]>(sql.sql).all(...sql.params as number[])
    const compiled = Projection.compile(plan)
    expect(compiled.decodeRows(sql, rows)).toEqual([
      { author: 2, profile: null },
      { author: 1, profile: { id: 0, description: null } }
    ])
    expect(Schema.is(compiled.schema)({ author: 1, profile: null })).toBe(false)
    expect(renderer.render(matched)).toEqual(original)
  } finally {
    sqlite.close()
  }
})

test("an untyped operand still has to match exact paths, presence columns and SQL types", () => {
  const nested = Q.select({ item: { id: Q.literal(1) } })
  const dotted = Q.select({ "item.id": Q.literal(2) })
  const flag = Q.select({ item: { id: Q.literal(false) } })
  const plain = Q.select({ item: { $present: Q.isNotNull(authors.id), id: authors.id } }).pipe(Q.from(authors))
  const grouped = Q.select({ item: Selection.optional(authors.id, { id: authors.id }) }).pipe(Q.from(authors))
  expect(() => Q.unionAll(nested, unsafeNever(dotted))).toThrow("matching paths")
  expect(() => Q.unionAll(plain, unsafeNever(grouped))).toThrow("matching paths")
  expect(() => Q.unionAll(nested, unsafeNever(flag))).toThrow("common SQL result type")
  const numeric = Q.select({ item: { id: Q.cast(1, Sq.Type.double()) } })
  expect(() => Q.unionAll(numeric, unsafeNever(flag))).toThrow("common SQL result type")
})

test("PostgreSQL equality is required only for comparisons", () => {
  const docs = Table.make("docs", { body: Column.json(Schema.Number) })
  const json = Q.select({ body: docs.body }).pipe(Q.from(docs))
  const pg = Pg.Renderer.make()
  expect(pg.render(Q.unionAll(json, json)).sql).toContain("union all")
  expect(() => pg.render(unsafeNever(Q.union(json, json)))).toThrow()
  expect(() => pg.render(unsafeNever(Q.exceptAll(json, json)))).toThrow()
  expect(() => pg.render(unsafeNever(Q.intersectAll(json, json)))).toThrow()
})

test("an unchanged derived or CTE projection retains the correlations between set columns", () => {
  const one = Q.select({ n: Q.literal(1), label: Q.literal("one") })
  const two = Q.select({ label: Q.literal("two"), n: Q.literal(2) })
  const rows = Q.unionAll(one, two)
  const source = rows.pipe(Q.as("source"))
  const cte = rows.pipe(Q.with("choices"))
  const derived = Q.select({ ...source.columns }).pipe(Q.from(source))
  const rebound = Q.select({ ...cte.columns }).pipe(Q.from(cte))
  for (const schema of [Q.resultSchema(rows), Q.resultSchema(derived), Q.resultSchema(rebound)]) {
    const accepts = Schema.is(schema)
    expect(accepts({ n: 1, label: "one" })).toBe(true)
    expect(accepts({ n: 2, label: "two" })).toBe(true)
    expect(accepts({ n: 1, label: "two" })).toBe(false)
  }
})

const cells = Table.make("cells", {
  n: Column.text().pipe(Column.schema(Schema.NumberFromString)), label: Column.text()
})
const numeric = Q.select({ tag: Q.literal("numeric"), x: cells.n }).pipe(Q.from(cells))
const text = Q.select({ x: cells.label, tag: Q.literal("text") }).pipe(Q.from(cells))
const tagged = Q.unionAll(numeric, text)
const derived = tagged.pipe(Q.as("d"))
const rebound = Q.select({ ...derived.columns }).pipe(Q.from(derived))

test("overlapping wire codecs decode the complete set arm before and after rebinding", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec("create table cells(n text, label text); insert into cells values ('42','42')")
    const cte = tagged.pipe(Q.with("choices"))
    const repeated = rebound.pipe(Q.as("again"))
    const wrapped = Q.select({ x: repeated.x, tag: repeated.tag }).pipe(Q.from(repeated))
    const fromCte = Q.select({ ...cte.columns }).pipe(Q.from(cte))
    const expected = [{ tag: "numeric", x: 42 }, { tag: "text", x: "42" }] as const
    const renderer = Sq.Renderer.make()
    for (const plan of [tagged, rebound, wrapped, fromCte, Q.unionAll(text, numeric)]) {
      const sql = renderer.render(plan)
      const projection = Projection.compile(plan)
      const rows = sqlite.query<Projection.FlatRow, string[]>(sql.sql).all(...sql.params as string[])
      const decoded = projection.decodeRows(sql, rows)
      expect(decoded).toHaveLength(2)
      expect(decoded).toEqual(expect.arrayContaining([...expected]))
      expect(decoded.every(Schema.is(projection.schema))).toBe(true)
    }
    const filtered = Q.select({ label: derived.x, tag: derived.tag }).pipe(
      Q.from(derived), Q.where(Q.eq(derived.tag, "text"))
    )
    const sql = renderer.render(filtered)
    const rows = sqlite.query<Projection.FlatRow, string[]>(sql.sql).all(...sql.params as string[])
    expect(Projection.compile(filtered).decodeRows(sql, rows)).toEqual([{ tag: "text", label: "42" }])
  } finally {
    sqlite.close()
  }
})

test("indistinguishable set arms must agree on the decoded value", () => {
  const a = Q.select({ x: cells.n }).pipe(Q.from(cells))
  const b = Q.select({ x: cells.label }).pipe(Q.from(cells))
  const droppedTag = Q.select({ x: derived.x }).pipe(Q.from(derived))
  const renderer = Sq.Renderer.make()
  for (const plan of [Q.unionAll(a, b), Q.unionAll(b, a), droppedTag]) {
    const projection = Projection.compile(plan)
    const sql = renderer.render(plan)
    let calls = 0
    try {
      projection.decode(sql, { x: "42" }, {
        rowOffset: 11, valueMappings: { text: { fromDriver: value => { calls++; return value } } }
      })
      throw new Error("Expected an ambiguous decoder error")
    } catch (error) {
      expect(error).toMatchObject({
        _tag: "RowDecodeError", stage: "schema", projection: { path: ["x"] }, rowIndex: 11,
        cause: { message: expect.stringContaining("Ambiguous set codecs") }
      })
    }
    expect(calls).toBe(1)
  }
  const checked = Table.make("checked", { n: Column.text().pipe(Column.schema(Schema.FiniteFromString)) })
  const finite = Q.unionAll(Q.select({ x: checked.n }).pipe(Q.from(checked)), b)
  expect(Projection.compile(finite).decode(renderer.render(finite), { x: "text" })).toEqual({ x: "text" })
  const shared = Q.unionAll(a, a)
  expect(Projection.compile(shared).decode(renderer.render(shared), { x: "42" })).toEqual({ x: 42 })
})

test("joined aliases decode their own set arm independently, including a missing row", () => {
  const other = tagged.pipe(Q.as("other"))
  const plan = Q.select({ left: { ...derived.columns }, right: { ...other.columns } }).pipe(
    Q.from(derived), Q.leftJoin(other, Q.eq(derived.x, other.x))
  )
  const projection = Projection.compile(plan)
  const sql = Sq.Renderer.make().render(plan)
  const left = { tag: "numeric", x: 42 } as const
  const encoded = { left__tag: "numeric", left__x: "42" }
  expect(projection.decode(sql, { ...encoded, right__tag: "text", right__x: "42" }))
    .toEqual({ left, right: { tag: "text", x: "42" } })
  expect(projection.decode(sql, { ...encoded, right__tag: null, right__x: null }))
    .toEqual({ left, right: { tag: null, x: null } })
})
