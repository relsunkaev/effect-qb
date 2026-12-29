import { expect, test } from "bun:test"
import { Casing, Column, Index, Query, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { unsafeAny } from "../../helpers/unsafe.ts"

const base = Table.make("inventory", {
  code: Column.text(), amount: Column.int(), store: Column.int()
})
const row = { code: "a", amount: 1, store: 2 }

test("an index's final column keys replace its original target in both conflict builders", () => {
  const indexed = base.pipe(Index.make(t => t.code).pipe(
    Pg.Index.uniqueIndex,
    Pg.Index.keys((t: typeof base) => [{ column: t.store }, { column: t.amount, order: "desc" }])
  ))
  expect(indexed[Table.TypeId].conflictArbiters).toMatchObject([{ columns: ["store", "amount"] }])
  const sql = Pg.Renderer.make().render(Query.upsert(indexed, row, ["amount", "store"])).sql
  expect(sql).toContain('on conflict ("amount", "store")')
  expect(() => unsafeAny(Query.upsert)(indexed, row, "code")).toThrow(/Conflict target/)
  expect(() => Query.insert(indexed, row).pipe(unsafeAny(Query.onConflict("code")))).toThrow(/Conflict target/)
  expect(() => unsafeAny(Query.upsert)(indexed, row, ["store", "store"])).toThrow(/Conflict target/)
})

test("partial targets require a predicate and expression keys cannot be omitted", () => {
  const predicate = Query.gt(base.store, 0)
  const partial = base.pipe(Index.make(t => t.code).pipe(
    Pg.Index.key((t: typeof base) => t.amount), Pg.Index.uniqueIndex, Pg.Index.where(predicate)
  ))
  expect(() => unsafeAny(Query.upsert)(partial, row, "amount")).toThrow(/Conflict target/)
  const plan = Query.insert(partial, row).pipe(Pg.Query.onConflict({ columns: "amount", where: predicate }))
  expect(Pg.Renderer.make().render(plan).sql).toContain('on conflict ("amount") where')
  const mixed = base.pipe(Index.make(t => t.code).pipe(Pg.Index.uniqueIndex, Pg.Index.keys(t => [
    { column: t.amount }, { expression: Pg.Function.lower(t.code) }
  ])))
  expect(mixed[Table.TypeId].conflictArbiters).toEqual([])
  expect(() => unsafeAny(Query.upsert)(mixed, row, "amount")).toThrow(/Conflict target/)
})

test("deferrable constraints cannot arbitrate conflict updates by column or name", () => {
  const deferred = base.pipe(Unique.make(t => t.code).pipe(Unique.named("code_key"), Pg.Unique.deferrable))
  expect(() => unsafeAny(Query.upsert)(deferred, row, "code")).toThrow(/Conflict target/)
  expect(() => Query.insert(deferred, row).pipe(unsafeAny(Pg.Query.onConflict({ constraint: "code_key" })))).toThrow(/deferrable/)
})

test("deferrable constraints cannot be selected by their rendered name", () => {
  const opts = { name: "ordersKey", deferrable: true } as const
  const fields = { id: Column.int().pipe(Pg.Column.unique.options(opts)) }
  const plain = Table.make("Orders", fields)
  const cased = Casing.make("snake_case").table("Orders", fields)
  const conflict = Pg.Query.onConflict({ constraint: "orders_key" })
  const pg = Pg.Renderer.make()
  expect(() => pg.render(Query.insert(cased, { id: 1 }).pipe(conflict))).toThrow(/deferrable/)
  const plan = Query.insert(plain, { id: 1 }).pipe(conflict)
  expect(() => pg.pipe(Casing.withCasing("snake_case")).render(plan)).toThrow(/deferrable/)
  expect(pg.render(plan).sql).toContain('on conflict on constraint "orders_key"')
})

test("class options resolve selectors before checking their unique keys", () => {
  class Products extends Table.Class<Products>("inventory")({ code: Column.text(), amount: Column.int(), store: Column.int() }) {
    static override readonly [Table.options] = [Unique.make((t: typeof base) => t.code)] as const
  }
  expect(Products[Table.TypeId].conflictArbiters).toMatchObject([{ columns: ["code"] }])
})

test("selectors and conflict expressions compare physical identifiers under each casing rule", () => {
  const fields = { id: Column.int().pipe(Column.primaryKey), skuCode: Column.text() }
  const target = Casing.make("snake_case").table("QbOrders", fields)
  const other = Table.make("QbOrders", fields)
  const alternate = Casing.make({ columns: name => name.toUpperCase(), tables: "snake_case" }).table("QbOrders", fields)
  const render = Pg.Renderer.make().render
  const values = { id: 1, skuCode: "AB" }
  for (const foreign of [other, alternate]) {
    expect(() => target.pipe(Unique.make(() => foreign.skuCode))).toThrow(/does not belong/)
    expect(() => target.pipe(Index.make((t: typeof target) => t.id).pipe(
      Pg.Index.uniqueIndex, Pg.Index.key(() => foreign.skuCode)
    ))).toThrow(/does not belong/)
    expect(() => render(Query.upsert(target, values, "id", {
      skuCode: Query.excluded(foreign.skuCode)
    }))).toThrow(/does not belong/)
  }
  const same = Casing.make({ columns: "snake_case", tables: () => "qb_orders" }).table("QbOrders", fields)
  const unique = target.pipe(Unique.make(() => same.skuCode))
  expect(render(Query.upsert(unique, values, "skuCode")).sql).toContain('on conflict ("sku_code")')
  const plan = Query.upsert(target, values, "id", { skuCode: Query.excluded(other.skuCode) })
  expect(Pg.Renderer.make().pipe(Casing.withCasing("snake_case")).render(plan).sql).toContain('excluded."sku_code"')
})

test("a captured column needs to exist on the table receiving the option", () => {
  const larger = Table.make("inventory", { code: Column.text(), missing: Column.int() })
  const index = Index.make((t: typeof base) => t.code)
  for (const option of [
    Unique.make(() => larger.missing), Index.make(() => larger.missing),
    index.pipe(Pg.Index.key(unsafeAny(() => larger.missing))),
    index.pipe(Pg.Index.include(unsafeAny(() => larger.missing)))
  ]) {
    expect(() => base.pipe(unsafeAny(option))).toThrow(/does not belong/)
  }
  expect(base.pipe(Unique.make(() => larger.code))[Table.TypeId].conflictArbiters)
    .toMatchObject([{ columns: ["code"] }])
})

test("rebuilding an alias keeps its physical table and binds columns in the new schema", () => {
  const users = Table.make("users", { userId: Column.int() })
  const alias = Table.alias(users, "u").pipe(Casing.withCasing("snake_case"))
  const audit = Pg.Schema.make("audit").withSchema(Table.alias(alias, "history"))
  const render = Pg.Renderer.make()
  expect(render.render(Query.select({ id: alias.userId }).pipe(Query.from(alias))).sql)
    .toBe('select "u"."user_id" as "id" from "users" as "u"')
  expect(render.render(Query.select({ id: audit.userId }).pipe(Query.from(audit))).sql)
    .toBe('select "history"."user_id" as "id" from "audit"."users" as "history"')
})

test("proxies can be revoked after insert binding but cannot bypass hidden-column checks", () => {
  const table = Table.make("items", {
    id: Column.int(), label: Column.text().pipe(Column.default(Query.literal("default")))
  })
  const capture = () => {
    const row = Proxy.revocable({ id: 1 }, {})
    const columns = Proxy.revocable({ id: [1] as const }, {})
    const values = Query.values([row.proxy])
    const arrays = Query.unnest(columns.proxy, "batch")
    return { values, arrays, revoke() { row.revoke(); columns.revoke() } }
  }
  const source = capture()
  const insert = Query.insert(table)
  const byRow = insert.pipe(Query.from(source.values))
  const byColumn = insert.pipe(Query.from(source.arrays))
  source.revoke()
  const renderer = Pg.Renderer.make()
  expect(renderer.render(byRow).sql).toContain('insert into "items" ("id")')
  expect(renderer.render(byColumn).sql).toContain('insert into "items" ("id")')
  const unavailable = capture()
  unavailable.revoke()
  expect(() => insert.pipe(Query.from(unavailable.values))).toThrow(/remain readable.*label/)
  expect(() => insert.pipe(Query.from(unavailable.arrays))).toThrow(/remain readable.*label/)
})

test("EXCLUDED is visible to conflict updates and action predicates only", () => {
  const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
  const target = Table.make("balances", fields)
  const source = Table.make("updates", fields)
  const input = { id: 1, amount: 10 }
  const incoming = Query.excluded(target.amount)
  const update = { amount: incoming }
  const where = Query.gt(incoming, 0)
  const insert = Query.insert(target, input)
  const render = Pg.Renderer.make().render
  const action = insert.pipe(Pg.Query.onConflict("id", { update, where }))
  expect(render(action).sql).toContain('do update set "amount" = excluded."amount" where (excluded."amount" >')
  const nested = Query.select({ amount: incoming })
  expect(render(insert.pipe(Pg.Query.onConflict("id", { update, where: Query.exists(nested) }))).sql)
    .toContain('where exists (select excluded."amount"')
  const on = Query.eq(target.id, source.id)
  for (const plan of [
    insert.pipe(Pg.Query.onConflict({ columns: "id", where }, { update, where })),
    Query.insert(target, { id: 1, amount: incoming }),
    Query.upsert(target, { id: 1, amount: incoming }, "id", update),
    Query.upsert(target, input, "id", update).pipe(Query.returning({ amount: incoming })),
    action.pipe(Query.returning({ amount: Query.scalar(nested) })),
    Query.update(target, update).pipe(Query.allowAllRows),
    Query.merge(target, source, on, { whenMatched: { update } }),
    Query.merge(target, source, where, { whenMatched: { delete: true } }),
    Query.merge(target, source, on, { whenMatched: { delete: true, predicate: where } }),
    Query.merge(target, source, on, { whenNotMatched: { values: { id: source.id, amount: incoming } } })
  ]) {
    expect(() => unsafeAny(render)(plan)).toThrow(/only supported inside insert conflict handlers/)
  }
})
