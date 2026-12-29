import { Column, Query, Table } from "effect-qb"
import * as Citext from "effect-qb/postgres/citext"

const fields = Table.make("fields", {
  name: Column.text(), columns: Column.int(), schemas: Column.text(), pipe: Column.int()
})
const alias = Table.alias(fields, "f")
const select = fields.pipe(t => Query.select(t.columns).pipe(Query.from(t)))
const row: Query.ResultRow<typeof select> = { name: "Ada", columns: 1, schemas: "crm", pipe: 2 }
const schema = alias.schemas.select
const actual: typeof alias.columns.name = alias.name
// @ts-expect-error a name field is a column expression, never the source's name
const literal: string = fields.name
// @ts-expect-error ordinary text columns need a cast to citext, including columns called name
Citext.eq(alias.name, "Ada")
// @ts-expect-error columns is the field map, use fields.columns.columns for the SQL expression
Query.eq(fields.columns, 1)
const ordinary = Table.make("books", { id: Column.int() })
const name: "books" = ordinary.name
