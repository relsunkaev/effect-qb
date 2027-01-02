import { expect, test } from "bun:test"
import { Casing, Column, ForeignKey, Index, PrimaryKey, Query, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const close = (tables: Record<string, Table.AnyTable>) => Table.closedSchema(tables)
const users = Table.make("users", { id: Column.int(), tenant: Column.int() })
const posts = Table.make("posts", { userId: Column.int().pipe(Column.references(() => users.id)) })
const keyed = users.pipe(Unique.make(t => t.id))

test("a closed schema checks lazy targets, including keys applied after the reference", () => {
  const db = { users: keyed, posts }
  const closed = Table.closedSchema(db)
  expect(closed.users).toBe(keyed)
  for (const renderer of [Pg.Renderer.make(), My.Renderer.make(), Sq.Renderer.make()]) {
    expect(renderer.render(Query.createTable(closed.posts)).sql).toContain("references")
  }
  expect(() => close({ users, posts })).toThrow("posts(userId) references public.users(id)")
  expect(() => close({ posts })).toThrow("Missing table")
  expect(() => close({ users: Table.alias(keyed, "u"), posts })).toThrow("table declarations")
  expect(() => close({ users, keyed, posts })).toThrow("Duplicate table")
  expect(() => close({ users: Pg.Schema.make("tenant").withSchema(keyed), posts })).toThrow("Missing table")
})

test("composite keys must be complete, immediate and unconditional", () => {
  const accounts = users.pipe(PrimaryKey.make(t => [t.id, t.tenant]))
  const rows = Table.make("rows", { userId: Column.int(), tenant: Column.int() }).pipe(
    ForeignKey.make(t => [t.tenant, t.userId], () => [users.tenant, users.id])
  )
  expect(Table.closedSchema({ accounts, rows }).accounts).toBe(accounts)
  expect(() => close({ accounts, posts })).toThrow("Missing immediate")
  expect(() => close({ users: keyed, rows })).toThrow("Missing immediate")
  const deferred = users.pipe(Unique.make((t: typeof users) => t.id).pipe(Pg.Unique.deferrable))
  const partial = users.pipe(Table.option({ kind: "index", columns: ["id"], unique: true, predicate: Query.literal(true) }))
  for (const table of [deferred, partial]) {
    expect(() => close({ table, posts })).toThrow("Missing immediate")
  }
  const indexed = users.pipe(Index.make((t: typeof users) => t.id).pipe(Pg.Index.uniqueIndex))
  expect(Table.closedSchema({ indexed, posts }).indexed).toBe(indexed)
})

test("closed schemas resolve cycles after all declarations exist", () => {
  const people = Table.make("people", { id: Column.int().pipe(Column.primaryKey), ref: Column.int() })
  const other = Table.make("other", {
    id: Column.int().pipe(Column.primaryKey),
    person: Column.int().pipe(Column.references(() => people.id))
  })
  const linked = people.pipe(
    ForeignKey.make(t => t.id, () => people.id),
    ForeignKey.make(t => t.ref, () => other.id)
  )
  const closed = Table.closedSchema({ linked, other })
  expect(Pg.Renderer.make().render(Query.createTable(closed.linked)).sql).toContain('"other"')
})

test("dynamic declarations cannot substitute stale types or physical names", () => {
  const stale = Table.make("users", { id: Column.text().pipe(Column.primaryKey) })
  expect(() => close({ stale, posts })).toThrow("Incompatible foreign key")
  const original = Table.make("authors", { authorId: Column.int().pipe(Column.primaryKey) })
  const renamed = original.pipe(Casing.withCasing("snake_case"))
  const pages = Table.make("pages", { author: Column.int().pipe(Column.references(() => original.authorId)) })
  expect(() => close({ pages, renamed })).toThrow("Incompatible foreign key")
})

test("a closed schema snapshots each reference while open declarations stay lazy", () => {
  const key = (name: string) => Table.make(name, { id: Column.int().pipe(Column.primaryKey) })
  let target = key("good")
  const child = Table.make("child", { ref: Column.int().pipe(Column.references(() => target.id)) })
  const rows = Table.make("rows", { ref: Column.int() }).pipe(ForeignKey.make(t => t.ref, () => target.id))
  const closed = Table.closedSchema({ target, child, rows })
  target = key("missing")
  const renderer = Pg.Renderer.make()
  expect(renderer.render(Query.createTable(closed.child)).sql).toContain('"good"')
  expect(renderer.render(Query.createTable(closed.rows)).sql).toContain('"good"')
  expect(renderer.render(Query.createTable(closed.child.pipe(Unique.make(t => t.ref)))).sql).toContain('"good"')
  expect(renderer.render(Query.createTable(closed.rows.pipe(Unique.make(t => t.ref)))).sql).toContain('"good"')
  expect(renderer.render(Query.createTable(child)).sql).toContain('"missing"')
  expect(renderer.render(Query.createTable(rows)).sql).toContain('"missing"')
})

test("raw target names and column lists are captured once", () => {
  const ref = { tableName: "users", columns: ["id"] as [string] }
  let calls = 0
  const rows = Table.make("rows", { ref: Column.int() }).pipe(Table.option({
    kind: "foreignKey", columns: ["ref"], references: () => {
      calls++
      return ref
    }
  }))
  const closed = Table.closedSchema({ keyed, rows })
  ref.tableName = "missing"
  ref.columns[0] = "other"
  const renderer = Pg.Renderer.make()
  const sql = renderer.render(Query.createTable(closed.rows)).sql
  expect(sql).toContain('"users"')
  expect(sql).toContain('"id"')
  expect(calls).toBe(1)
  expect(renderer.render(Query.createTable(rows)).sql).toContain('"other"')
})

test("snapshotting a class preserves its constructor and table-level declaration", () => {
  const key = (name: string) => Table.make(name, { id: Column.int().pipe(Column.primaryKey) })
  let target = key("good")
  const fields = { ref: Column.int() }
  const rows = Table.make("rows", fields)
  class Rows extends Table.Class<Rows, "public", "rows">("rows")(fields) {
    static override readonly [Table.options] = [
      ForeignKey.make((t: typeof rows) => t.ref, () => target.id)
    ] as const
  }
  const closed = Table.closedSchema({ target, Rows })
  target = key("missing")
  expect(new closed.Rows()).toBeInstanceOf(Rows)
  const renderer = Pg.Renderer.make()
  expect(renderer.render(Query.createTable(closed.Rows)).sql).toContain('"good"')
  expect(renderer.render(Query.createTable(Rows)).sql).toContain('"missing"')
})

test("failure leaves earlier valid declarations open", () => {
  const key = (name: string) => Table.make(name, { id: Column.int().pipe(Column.primaryKey) })
  let target = key("first")
  const child = Table.make("child", { ref: Column.int().pipe(Column.references(() => target.id)) })
  expect(() => close({ target, child, posts })).toThrow("Missing table")
  target = key("second")
  expect(Pg.Renderer.make().render(Query.createTable(child)).sql).toContain('"second"')
  expect(() => Table.closedSchema({ target, child })).not.toThrow()
})
