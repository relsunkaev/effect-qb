import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Cast, Column, Projection, Query, Statement, Table } from "effect-qb"
import * as Inspection from "effect-qb/inspection"
import * as Pg from "effect-qb/postgres"
import * as Citext from "effect-qb/postgres/citext"

const ci = Citext.make("extensions")
const accounts = Table.make("accounts", {
  email: ci.column().pipe(Column.unique),
  alias: ci.column().pipe(Column.nullable)
})
const renderer = Pg.Renderer.make()

test("citext qualifies the operators and casts and leaves patterns bound", () => {
  const query = Query.select({
    same: ci.eq(accounts.email, "A"),
    different: ci.neq(accounts.email, "B"),
    matches: ci.like(accounts.alias, "O'B%")
  }).pipe(Query.from(accounts))
  const { sql, params } = renderer.render(query)
  expect(sql).toContain('("accounts"."email" operator("extensions".=) cast($1 as extensions.citext))')
  expect(sql).toContain('("accounts"."email" operator("extensions".<>) cast($2 as extensions.citext))')
  expect(sql).toContain('("accounts"."alias" operator("extensions".~~) cast($3 as extensions.citext))')
  expect(params).toEqual(["A", "B", "O'B%"])
  expect(Query.analyze(query)).toMatchObject({ reads: ["accounts"], opaque: false, extensions: ["citext"] })

  const byEmail = Statement.make({ email: accounts.email }, ({ email }) =>
    Query.select({ email: accounts.email }).pipe(Query.from(accounts), Query.where(ci.eq(accounts.email, email))))
  const bound = Pg.Compiler.compile(byEmail).bind({ email: "Ada" })
  expect(bound.sql).toContain('where ("accounts"."email" operator("extensions".=) cast($1 as extensions.citext))')
  expect(bound.params).toEqual(["Ada"])
})

test("citext columns, casts and literal comparisons report the installation requirement independently", () => {
  const ddl = Query.createTable(accounts)
  expect(renderer.render(ddl).sql).toContain('"email" extensions.citext not null, "alias" extensions.citext, unique ("email")')
  const same = Query.select({ same: Citext.eq("Ada", "ada") })
  expect(renderer.render(same).sql).toContain("(cast($1 as citext) = cast($2 as citext))")
  expect(Projection.describe(accounts.email).extensions).toEqual(["citext"])
  for (const plan of [
    ddl,
    Query.insert(accounts, { email: "Ada" }),
    Query.select({ email: accounts.email }).pipe(Query.from(accounts)),
    Query.select({ name: Cast.to("Ada", ci.type()) }),
    same
  ]) {
    const report = Inspection.analyze(plan)
    expect(Inspection.check(report, { dialect: "postgres", extensions: [] }))
      .toEqual([{ reason: "extension", missing: "citext" }])
    expect(Inspection.check(report, { dialect: "postgres", extensions: ["citext"] })).toEqual([])
  }
})

test("citext rejects invalid type qualifiers and mismatched SQL operands", () => {
  expect(Citext.make('my"schema').type().kind).toBe('"my""schema".citext')
  for (const name of ["", "a\0b", "a".repeat(64), "é".repeat(32)]) {
    expect(() => Citext.make(name)).toThrow(TypeError)
  }
  const ordinary = Table.make("ordinary", { display: Column.text() })
  expect(() => ci.eq(ordinary.display as never, "Ada")).toThrow("Expected a PostgreSQL extensions.citext argument")
  const matches = ci.eq(Cast.to(ordinary.display, ci.type()), "Ada")
  const query = Query.select({ matches }).pipe(Query.from(ordinary))
  expect(renderer.render(query).sql).toContain('cast("ordinary"."display" as extensions.citext) operator("extensions".=)')
})

test("generic comparisons keep citext spelling and still infer SQL nullability", () => {
  const users = Table.make("users", {
    email: Citext.column().pipe(Column.nullable),
    display: Column.text().pipe(Column.exactStringEquality)
  })
  const select = Query.select({ email: users.email, display: users.display }).pipe(
    Query.from(users), Query.where(Query.eq(users.display, "Ada"))
  )
  for (const condition of [
    Query.eq(users.email, "test"),
    Query.eq("test", users.email),
    Query.isNotDistinctFrom(users.email, "test"),
    Query.in(users.email, "test", "other"),
    Query.or(Query.eq(users.email, "TEST"), Query.eq(users.email, "test")),
    Query.and(Query.eq(users.email, "TEST"), Query.eq(users.email, "test"))
  ]) {
    const accepts = Schema.is(Query.resultSchema(select.pipe(Query.where(condition))))
    expect(accepts({ email: "TesT", display: "Ada" })).toBe(true)
    expect(accepts({ email: null, display: "Ada" })).toBe(false)
    expect(accepts({ email: "test", display: "ada" })).toBe(false)
  }
  const distinct = select.pipe(Query.where(Query.isDistinctFrom(users.email, "test")))
  expect(Schema.is(Query.resultSchema(distinct))({ email: null, display: "Ada" })).toBe(true)
  const alias = Query.select({ alias: accounts.alias }).pipe(
    Query.from(accounts), Query.where(Query.in(accounts.alias, "test", "other"))
  )
  expect(Schema.is(Query.resultSchema(alias))({ alias: "TesT" })).toBe(true)
})
