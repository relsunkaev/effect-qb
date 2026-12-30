import { expect, test } from "bun:test"
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

test("table and alias preserve columns, schemas and pipe with identically named SQL fields", () => {
  const fields = Table.make("fields", {
    name: Column.text(), columns: Column.int(), schemas: Column.text(), pipe: Column.int()
  })
  const alias = Table.alias(fields, "f")
  for (const t of [fields, alias]) {
    expect(Schema.is(t.schemas.select)({ name: "name", columns: 1, schemas: "all", pipe: 2 })).toBe(true)
    expect(t.name).toBe(t.columns.name)
  }
  const renderer = Pg.Renderer.make()
  for (const { sql } of [
    renderer.render(fields.pipe(t => Query.select(t.columns).pipe(Query.from(t)))),
    renderer.render(alias.pipe(t => Query.select(t.columns).pipe(Query.from(t))))
  ]) {
    for (const column of ["name", "columns", "schemas", "pipe"]) expect(sql).toContain(`as "${column}"`)
  }
})
