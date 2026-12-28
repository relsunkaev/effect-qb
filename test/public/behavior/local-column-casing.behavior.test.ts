import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Casing, Column, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const pg = Pg.Renderer.make().pipe(Casing.withCasing("snake_case"))
const mysql = My.Renderer.make().pipe(Casing.withCasing("snake_case"))
const sqlite = Sq.Renderer.make().pipe(Casing.withCasing("snake_case"))
const users = Table.alias(Table.make("MyTable", {
  userId: Column.int(), displayText: Column.text()
}), "UserAlias")
const inner = Query.select({
  displayName: Query.as(users.displayText, "displayName"),
  nested: { userId: users.userId }
}).pipe(Query.from(users))

const body = 'select "UserAlias"."display_text" as "displayName", "UserAlias"."user_id" as "nested__userId" from "my_table" as "UserAlias"'
const outer = 'select "LocalRows"."displayName" as "label", "LocalRows"."nested__userId" as "id" from '

for (const source of [inner.pipe(Query.with("LocalRows")), inner.pipe(Query.as("LocalRows"))]) {
  test(`${source.kind} preserves explicit and nested output aliases while casing physical columns`, () => {
    const plan = Query.select({ label: source.displayName, id: source.nested.userId }).pipe(Query.from(source))
    const expected = source.kind === "cte"
      ? `with "LocalRows" as (${body}) ${outer}"LocalRows"`
      : `${outer}(${body}) as "LocalRows"`
    expect(pg.render(plan).sql).toBe(expected)
    expect(mysql.render(plan).sql).toBe(expected.replaceAll('"', "`"))
    const { sql } = sqlite.render(plan)
    expect(sql).toBe(expected)
    const db = new Database(":memory:")
    try {
      db.run("create table my_table (user_id int, display_text text)")
      db.run("insert into my_table values (23, 'hello')")
      expect(db.query(sql).all()).toEqual([{ label: "hello", id: 23 }])
    } finally {
      db.close()
    }
  })
}

test("lateral sources preserve explicit and nested output aliases", () => {
  const source = inner.pipe(Query.lateral("LocalRows"))
  const plan = Query.select({ label: source.displayName, id: source.nested.userId }).pipe(Query.from(source))
  const expected = `${outer}lateral (${body}) as "LocalRows"`
  expect(pg.render(plan).sql).toBe(expected)
  expect(mysql.render(plan).sql).toBe(expected.replaceAll('"', "`"))
})

test("JavaScript callers can also reference output aliases that differ from field names", () => {
  const named = Query.select({ label: Query.as(users.displayText, "displayName") }).pipe(Query.from(users))
  // @ts-expect-error TypeScript requires derived projection aliases to match their selection paths.
  const source = Query.with("LocalRows")(named)
  const plan = Query.select({ label: source.label }).pipe(Query.from(source))
  const expected = 'select "LocalRows"."displayName" as "label" from "LocalRows"'
  expect(sqlite.render(plan).sql).toContain(expected)
  expect(pg.render(plan).sql).toContain(expected)
  expect(mysql.render(plan).sql).toContain(expected.replaceAll('"', "`"))
})
