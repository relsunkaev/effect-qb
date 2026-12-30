import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Casing, Column, Index, Query as Q, Table, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const base = Casing.make("snake_case").table("LineItems", {
  itemId: Column.int().pipe(Column.primaryKey),
  skuCode: Column.text(),
  itemCount: Column.int()
})
const items = base.pipe(
  Unique.make((t: typeof base) => t.itemCount).pipe(Unique.named("quantityKey")),
  Index.make((t: typeof base) => t.skuCode).pipe(
    Index.named("positiveItems"), Pg.Index.uniqueIndex, Pg.Index.where(Q.gt(base.itemCount, 0))
  )
)
const row = { itemId: 1, skuCode: "x", itemCount: 2 }
const insert = Q.insert(items, row)

test("mixed and repeated actions fail before a column, predicate or earlier action is dropped", () => {
  for (const props of [{ where: true }, { columns: undefined }, { columns: "itemId" }, { columns: "itemId", where: false }]) {
    expect(() => insert.pipe(unsafeAny(Pg.Query.onConflict)({ constraint: "external", ...props }))).toThrow(/named conflict/)
  }
  const action = Q.onConflict("itemId")
  expect(() => unsafeAny(insert.pipe(action)).pipe(action)).toThrow(/one conflict handler/)
  expect(() => unsafeAny(Q.upsert(items, row, "itemId")).pipe(action)).toThrow(/one conflict handler/)
})

test("declared arbiters remember the table, predicate, final column keys and casing", () => {
  const pg = Pg.Renderer.make()
  const constraint = Pg.Query.conflictConstraint(items, "quantityKey")
  expect(pg.render(insert.pipe(Pg.Query.onConflict(constraint))).sql).toContain('on constraint "quantity_key"')
  expect(pg.render(insert.pipe(Pg.Query.onConflict({ constraint: "external" }))).sql).toContain('on constraint "external"')
  expect(() => unsafeAny(Pg.Query.conflictConstraint)(items, "external")).toThrow(/declared/)
  expect(() => unsafeAny(Pg.Query.conflictIndex)(items, "quantityKey")).toThrow(/unique index/)
  expect(() => insert.pipe(unsafeAny(Pg.Query.onConflict({ ...constraint, constraint: "external" })))).toThrow(/Changed conflict/)
  const partial = Pg.Query.conflictIndex(items, "positiveItems")
  const plan = insert.pipe(Pg.Query.onConflict(partial))
  const { sql, params } = pg.render(plan)
  expect(sql).toContain('on conflict ("sku_code") where ("item_count" > 0) do nothing')
  expect(params).toEqual([1, "x", 2])
  expect(() => Q.insert(base, row).pipe(unsafeAny(Pg.Query.onConflict(partial)))).toThrow(/different table/)
  expect(() => insert.pipe(unsafeAny(Pg.Query.onConflict({ ...partial, where: false })))).toThrow(/Changed conflict index/)
  const managed = Pg.Query.externalConflictIndex(base, ["skuCode"], Q.gt(base.itemCount, 5))
  expect(pg.render(Q.insert(base, row).pipe(Pg.Query.onConflict(managed))).sql).toContain('on conflict ("sku_code") where')
})

test("SQLite resolves a partial index with its declared literal threshold", () =>
  Effect.runPromise(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Sq.Executor.make()
    yield* db.execute(Q.createTable(items))
    yield* sql.unsafe("create unique index positive_items on line_items(sku_code) where item_count > 0")
    yield* db.execute(insert)
    const plan = Q.insert(items, { ...row, itemId: 2, itemCount: 4 }).pipe(Sq.Query.onConflict(
      Sq.Query.conflictIndex(items, "positiveItems"), { update: { itemCount: Q.excluded(items.itemCount) } }
    ))
    yield* db.execute(plan)
    const external = Sq.Query.externalConflictIndex(base, ["skuCode"], Q.gt(base.itemCount, 0))
    yield* db.execute(Q.insert(base, { ...row, itemId: 3, itemCount: 5 }).pipe(Sq.Query.onConflict(external)))
    expect(yield* db.execute(Q.select({ id: items.itemId, count: items.itemCount }).pipe(Q.from(items))))
      .toEqual([{ id: 1, count: 4 }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

test("MySQL any-key update and INSERT IGNORE are distinct, dialect-specific choices", () => {
  const loose = Table.make("loose", { amount: Column.int() })
  const plan = Q.insert(loose, { amount: 3 })
  const anyKey = plan.pipe(My.Query.onDuplicateKeyUpdate({ amount: 4 }))
  const ignore = plan.pipe(My.Query.insertIgnore)
  const mysql = My.Renderer.make()
  expect(mysql.render(anyKey).sql).toContain("on duplicate key update `amount` = ?")
  expect(mysql.render(ignore).sql).toMatch(/^insert ignore into/)
  expect(() => unsafeAny(Pg.Renderer.make().render)(anyKey)).toThrow()
  expect(() => unsafeAny(Sq.Renderer.make().render)(ignore)).toThrow()
  expect(() => unsafeAny(anyKey).pipe(My.Query.insertIgnore)).toThrow(/one conflict handler/)
})

test("VALUES checks both clause orders, even when input keys had widened", () => {
  const rows = Q.values([row, row])
  const initial = Q.insert(items)
  const action = Pg.Query.onConflict("itemId", { update: { itemCount: 3 }, checkDuplicateKeys: true })
  expect(() => initial.pipe(Q.from(rows), action)).toThrow(/Duplicate conflict key/)
  expect(() => initial.pipe(action, Q.from(rows))).toThrow(/Duplicate conflict key/)
  const named = Pg.Query.conflictConstraint(items, "quantityKey")
  const check = Pg.Query.onConflict(named, { update: { skuCode: "item" }, checkDuplicateKeys: true })
  expect(() => initial.pipe(Q.from(rows), check)).toThrow(/Duplicate conflict key/)
  const ignore = initial.pipe(Q.from(rows), Pg.Query.onConflict("itemId"))
  expect(Pg.Renderer.make().render(ignore).sql).toContain("do nothing")
})
