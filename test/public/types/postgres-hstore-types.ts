import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Hstore from "effect-qb/postgres/hstore"
import * as My from "effect-qb/mysql"

const hs = Hstore.make("extensions")
const items = Table.make("items", {
  labels: hs.column(),
  old: hs.column().pipe(Column.nullable),
  key: Column.text()
})
const insert: Table.InsertOf<typeof items> = { labels: { blank: null, literal: "NULL" }, key: "color" }
const update: Table.UpdateOf<typeof items> = { labels: {}, old: null }
const local: "hstore" = Hstore.type().kind
const qualified: "extensions.hstore" = hs.type().kind
const find = Query.select({
  value: hs.get(items.labels, items.key),
  present: hs.hasKey(items.labels, "blank"),
  contains: hs.contains(items.old, { color: "blue" }),
  patched: hs.merge(items.labels, { size: "S" }),
  stripped: hs.remove(items.old, "color"),
  absent: hs.remove(items.labels, null)
}).pipe(Query.from(items))
Pg.Renderer.make().render(find)
const result: Query.ResultRow<typeof find> = {
  value: null, present: true, contains: null, patched: { blank: null }, stripped: null, absent: null
}
const row: {
  value: string | null, present: boolean, contains: boolean | null,
  patched: Hstore.Entries, stripped: Hstore.Entries | null, absent: null
} = result

const compiled = Pg.Compiler.compile(Statement.make({ changes: items.labels }, ({ changes }) =>
  Query.select({ next: hs.merge(items.labels, changes) }).pipe(Query.from(items))))
compiled.bind({ changes: { color: null } })
// @ts-expect-error Prepared hstore parameters are records of text or null.
compiled.bind({ changes: { color: 1 } })
// @ts-expect-error A missing key still produces SQL NULL for a non-null column.
const value: string = result.value
// @ts-expect-error Existence always returns a boolean on non-null inputs.
const present: typeof result.present = null
// @ts-expect-error Nullable inputs propagate to the hstore result.
const stripped: Hstore.Entries = result.stripped
// @ts-expect-error A literal value must be text or null.
hs.merge(items.labels, { expires: 123 })
// @ts-expect-error Omit absent keys or use null for a stored null.
hs.contains(items.labels, { color: undefined })
// @ts-expect-error Columns of other types do not accept hstore operators.
hs.get(items.key, "color")
// @ts-expect-error Unqualified and schema-specific hstore types are distinct.
Hstore.contains(items.labels, {})
// @ts-expect-error hstore keys must be text.
hs.hasKey(items.labels, 42)
// @ts-expect-error hstore fields cannot contain nested objects.
Query.insert(items, { key: "color", labels: { color: { name: "red" } } })
// @ts-expect-error An hstore update requires a record.
Query.update(items, { labels: "color=>red" })
// @ts-expect-error The expression depends on the items table.
Pg.Renderer.make().render(Query.select({ value: hs.get(items.labels, "color") }))
// @ts-expect-error Even literal-only hstore operators require PostgreSQL.
My.Renderer.make().render(Query.select({ missing: Hstore.get({}, "color") }))
// @ts-expect-error Use make() to rely on the search path.
Hstore.make("")
void [local, qualified, insert, update, row, value, present, stripped]
