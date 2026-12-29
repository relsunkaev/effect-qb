import { expect, test } from "bun:test"
import { Column, Index, Query, Table, Unique } from "effect-qb"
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
  expect(() => Query.insert(deferred, row).pipe(Pg.Query.onConflict({ constraint: "code_key" }))).toThrow(/deferrable/)
})

test("class options resolve selectors before checking their unique keys", () => {
  class Products extends Table.Class<Products>("inventory")({ code: Column.text(), amount: Column.int(), store: Column.int() }) {
    static override readonly [Table.options] = [Unique.make((t: typeof base) => t.code)] as const
  }
  expect(Products[Table.TypeId].conflictArbiters).toMatchObject([{ columns: ["code"] }])
})
