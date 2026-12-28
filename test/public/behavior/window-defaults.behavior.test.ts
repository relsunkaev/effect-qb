import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Function as F, Projection, Query as Q, Table } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"

const items = Table.make("items", {
  id: Column.int(),
  value: Column.text().pipe(Column.schema(Schema.NumberFromString)),
  payload: Column.json(Schema.Struct({ score: Schema.NumberFromString }))
})
const spec = { orderBy: [{ value: items.id }] } as const
const offsets = Q.select({
  prev: F.lag(items.value, { spec, default: 99 }),
  next: F.lead(items.value, { spec, default: 33 })
}).pipe(Q.from(items))

test("lag and lead encode defaults as the value type while offsets remain integers", () => {
  expect(Pg.Renderer.make().render(offsets).params).toEqual([1, "99", 1, "33"])
  expect(Mysql.Renderer.make().render(offsets).params).toEqual(["99", "33"])
  expect(Sqlite.Renderer.make().render(offsets).params).toEqual([1, "99", 1, "33"])
})

test("window defaults respect driver mappings, zero offsets and SQL NULL", () => {
  const mapped = Table.make("mapped", {
    id: Column.int(),
    value: Column.text().pipe(
      Column.schema(Schema.NumberFromString),
      Column.driverValueMapping({ toDriver: (value) => `${typeof value}:${value}` }),
      Column.nullable
    )
  })
  const order = { orderBy: [{ value: mapped.id }] } as const
  const query = Q.select({
    prev: F.lag(mapped.value, { spec: order, offset: 0, default: 0 }),
    next: F.lead(mapped.value, { spec: order, default: null })
  }).pipe(Q.from(mapped))
  const rendered = Pg.Renderer.make().render(query)
  expect(rendered.params).toEqual([0, "string:0", 1])
  expect(rendered.sql).toContain('lead("mapped"."value", $3, null)')
})

test("SQLite decodes the first and last rows with the same codec as the inner values", () => {
  const database = new Database(":memory:")
  try {
    database.exec(`
      create table items (id integer primary key, value text, payload text);
      insert into items values (1, '111', '{"score":"11"}'), (2, '222', '{"score":"22"}')
    `)
    const rendered = Sqlite.Renderer.make().render(offsets)
    const rows = database.query<Projection.FlatRow, (string | number)[]>(rendered.sql)
      .all(...rendered.params as (string | number)[])
    expect(Projection.compile(offsets).decodeRows(rendered, rows)).toEqual([
      { prev: 99, next: 222 }, { prev: 111, next: 33 }
    ])

    const objects = Q.select({
      prev: Q.lag(items.payload, { spec, offset: 2, default: { score: 42 } }),
      next: Q.lead(items.payload, { spec })
    }).pipe(Q.from(items))
    const statement = Sqlite.Renderer.make().render(objects)
    expect(statement.params).toEqual([2, '{"score":"42"}'])
    const objectRows = database.query<Projection.FlatRow, (string | number)[]>(statement.sql)
      .all(...statement.params as (string | number)[])
    expect(Projection.compile(objects).decodeRows(statement, objectRows)).toEqual([
      { prev: { score: 42 }, next: { score: 22 } }, { prev: { score: 42 }, next: null }
    ])
  } finally {
    database.close()
  }
})
