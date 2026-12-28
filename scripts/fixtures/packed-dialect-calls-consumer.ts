import * as Schema from "effect/Schema"
import { Column, Query, Table } from "effect-qb"
import * as My from "./dist/dialect-mysql.js"
import * as Pg from "./dist/dialect-postgres.js"
import * as Sq from "./dist/dialect-sqlite.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const series = Pg.Query_generateSeries(1, 10, 2, "pages")
const pages = Query.select({ page: series.value }).pipe(Query.from(series), Pg.Query_distinctOn(series.value))
type Pages = Expect<Equal<Query.ResultRow<typeof pages>, { readonly page: number }>>
Pg.Renderer_make().render(pages)
// @ts-expect-error the alias must be nonempty
Pg.Query_generateSeries(1, 10, 2, "")
// @ts-expect-error DISTINCT ON requires at least one expression
Pg.Query_distinctOn()

const docs = Table.make("docs", {
  id: Pg.Column_int2(), title: Column.text().pipe(Column.nullable),
  body: Pg.Column_jsonb(Schema.Struct({ count: Schema.NumberFromString }))
})
const read = Query.select({ title: Pg.Function_lower(docs.title), count: docs.body.count }).pipe(Query.from(docs))
type Doc = Expect<Equal<Query.ResultRow<typeof read>, { readonly title: string | null; readonly count: string }>>
// @ts-expect-error LOWER requires a text operand
Pg.Function_lower(docs.id)

const items = Table.make("items", { id: Column.int().pipe(Column.primaryKey), title: Column.text() })
const tags = Table.make("tags", { itemId: Column.int() })
const targets = [items, tags] as const
const limited = Query.update(items, { title: "new" }).pipe(My.Query_orderBy(items.id), My.Query_limit(1))
type Ordered = Expect<Equal<Query.RequirementsOf<typeof limited>, "mysqlMutationOrder" | "mysqlMutationLimit">>
My.Renderer_make().render(limited)
My.Renderer_make().render(My.Query_update(targets, { items: { title: "new" }, tags: { itemId: 1 } }))
My.Renderer_make().render(My.Query_delete(targets))
// @ts-expect-error multi-table assignments check each target's column types
My.Query_update(targets, { items: { title: "new" }, tags: { itemId: "one" } })
// @ts-expect-error multi-table deletes cannot use LIMIT
My.Renderer_make().render(My.Query_delete(targets).pipe(My.Query_limit(1)))

const insert = Query.insert(items, { id: 1, title: "first" })
const update = { title: Query.excluded(items.title) }
Pg.Renderer_make().render(insert.pipe(Pg.Query_onConflict({ constraint: "items_pkey" }, { update })))
Sq.Renderer_make().render(insert.pipe(Sq.Query_onConflict("id", { update, where: Query.eq(items.id, 1) })))
// @ts-expect-error PostgreSQL conflict actions must match the column type
insert.pipe(Pg.Query_onConflict("id", { update: { title: 42 } }))
// @ts-expect-error SQLite cannot target a non-unique column
insert.pipe(Sq.Query_onConflict("title", { update }))
