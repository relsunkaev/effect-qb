import { expect, test } from "bun:test"
import { Column, Projection, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Ltree from "effect-qb/postgres/ltree"

const tree = Ltree.make("extensions")
const sections = Table.make("sections", {
  path: tree.column(),
  pattern: tree.patternType().column(),
  title: Column.text()
})
const renderer = Pg.Renderer.make()

test("ltree distinguishes path and pattern parameters and qualifies each operator", () => {
  const pattern = "Shop.*.Books'?"
  const query = Query.select({
    contains: tree.ancestorOf(sections.path, "Shop.Books"),
    matches: tree.matches(sections.path, pattern),
    attached: tree.concat(sections.path, "New")
  }).pipe(Query.from(sections), Query.where(tree.descendantOf(sections.path, "Shop")))
  const { sql, params } = renderer.render(query)
  expect(sql).toContain('operator("extensions".@>) cast($1 as extensions.ltree)')
  expect(sql).toContain('operator("extensions".~) cast($2 as extensions.lquery)')
  expect(sql).toContain('operator("extensions".||) cast($3 as extensions.ltree)')
  expect(sql).toContain('operator("extensions".<@) cast($4 as extensions.ltree)')
  expect(sql).not.toContain(pattern)
  expect(params).toEqual(["Shop.Books", pattern, "New", "Shop"])
  expect(Query.analyze(query)).toMatchObject({ reads: ["sections"], extensions: ["ltree"], opaque: false })
})

test("ltree keeps native SQL types up to the driver boundary", () => {
  const ddl = Query.createTable(sections)
  expect(renderer.render(ddl).sql).toContain('"path" extensions.ltree not null, "pattern" extensions.lquery not null')
  expect(Query.analyze(ddl).extensions).toEqual(["ltree"])
  expect(Projection.describe(sections.pattern).extensions).toEqual(["ltree"])

  const query = Query.select({
    count: tree.depth(tree.subpath(sections.path, 0, 2)),
    leaf: tree.subpath(sections.path, -1)
  }).pipe(Query.from(sections))
  const { sql, params } = renderer.render(query)
  expect(sql).toContain('"extensions"."nlevel"("extensions"."subpath"("sections"."path", cast($1 as int4), cast($2 as int4)))')
  expect(sql).toContain('("extensions"."subpath"("sections"."path", cast($3 as int4)))::pg_catalog.text')
  expect(params).toEqual([0, 2, -1])

  const plain = Query.select({ found: Ltree.matches("Shop.Books", "*.Books") })
  expect(renderer.render(plain).sql).toContain("(cast($1 as ltree) ~ cast($2 as lquery))")
  expect(Query.analyze(plain).extensions).toEqual(["ltree"])
})

test("ltree validates the schema, operand types and both subpath arities", () => {
  expect(Ltree.make("two.schemas").patternType().kind).toBe('"two.schemas".lquery')
  for (const name of ["", "a\0b", "a".repeat(64), "é".repeat(32)]) {
    expect(() => Ltree.make(name)).toThrow(TypeError)
  }
  expect(() => tree.matches(sections.path, sections.path as never)).toThrow("extensions.lquery")
  expect(() => tree.ancestorOf(sections.title as never, "Shop")).toThrow("extensions.ltree")
  expect(() => tree.subpath(sections.path, "1" as never)).toThrow("int4")
  expect(() => tree.subpath(sections.path, 0, "1" as never)).toThrow("int4")
  expect(() => Reflect.apply(tree.subpath, undefined, ["Shop"])).toThrow(TypeError)
  expect(() => Reflect.apply(tree.subpath, undefined, ["Shop", 0, 1, 2])).toThrow(TypeError)
})
