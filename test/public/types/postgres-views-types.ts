import * as Schema from "effect/Schema"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sqlite from "effect-qb/sqlite"

type Assert<T extends true> = T
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false

const users = Table.make("users", {
  id: Column.int(),
  label: Column.text().pipe(Column.nullable),
  payload: Column.json(Schema.Struct({ count: Schema.NumberFromString }))
})
const notes = Table.make("notes", { userId: Column.int(), content: Column.text() })
const select = Query.select({
  id: users.id, name: users.label, columns: users.payload, nested: { note: notes.content }
}).pipe(
  Query.from(users),
  Query.leftJoin(notes, Query.eq(users.id, notes.userId)),
  Query.where(Query.isNotNull(users.label))
)
const view = Pg.View.make("user_notes", select)
const plan = Query.select({
  id: view.id, name: view.name, note: view.nested.note, payload: view.columns, rawCount: view.columns.count
}).pipe(Query.from(view))
type Row = Query.ResultRow<typeof plan>
type Name = Assert<Equal<Row["name"], string>>
type Note = Assert<Equal<Row["note"], string | null>>
type Count = Assert<Equal<Row["payload"]["count"], number>>
type RawCount = Assert<Equal<Row["rawCount"], string>>
Pg.Renderer.make().render(plan)
const snapshot = Pg.Schema.make("reports").view("snapshot", plan, { materialized: true })
const joined = Query.select({ name: snapshot.name, id: users.id }).pipe(
  Query.from(users), Query.leftJoin(snapshot, Query.eq(snapshot.id, users.id))
)
type JoinedName = Assert<Equal<Query.ResultRow<typeof joined>["name"], string | null>>
Pg.Renderer.make().render(joined)

// @ts-expect-error a view is not a mutation target
Query.insert(view, { id: 1 })
// @ts-expect-error a view is not a mutation target
Query.update(view, { id: 1 })
// @ts-expect-error a view is not a mutation target
Query.delete(view)
// @ts-expect-error materialized views cannot be mutated
Query.delete(snapshot)
// @ts-expect-error a view is not a table definition
Query.createTable(view)
// @ts-expect-error views are PostgreSQL sources
My.Renderer.make().render(plan)
// @ts-expect-error views are PostgreSQL sources
Sqlite.Renderer.make().render(plan)
// @ts-expect-error a view cannot have an empty name
Pg.View.make("", select)
// @ts-expect-error SELECT missing its source
Pg.View.make("incomplete", Query.select({ id: users.id }))
// @ts-expect-error mutations cannot define a view
Pg.View.make("writes", Query.delete(users))
// @ts-expect-error sequence advancement makes a SELECT a write
Pg.View.make("side_effect", Query.select({ id: Pg.Function.nextVal(Pg.sequence("ids")) }))
// @ts-expect-error a locking SELECT cannot define a view
Pg.View.make("locked", select.pipe(Query.lock("update")))
// @ts-expect-error pipe is reserved by the view builder
Pg.View.make("reserved", Query.select({ pipe: Query.literal(1) }))
// @ts-expect-error nested aliases must remain unique
Pg.View.make("duplicate", Query.select({ a: { b: users.id }, a__b: users.id }).pipe(Query.from(users)))
// @ts-expect-error raw SQL metadata does not assert row types
Query.from(Pg.View.fromSql({ name: "raw", sql: "select 1", dependencies: [], materialized: false }))

const byId = Statement.make({ id: users.id }, ({ id }) => select.pipe(Query.where(Query.eq(users.id, id))))
// @ts-expect-error view definitions require a closed query without statement inputs
Pg.View.make("bound", byId.plan)
