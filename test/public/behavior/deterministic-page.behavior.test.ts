import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { Checked, Column, Query as Q, Table, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("items", {
  id: Column.int().pipe(Column.primaryKey),
  handle: Column.text().pipe(Column.unique),
  score: Column.int().pipe(Column.nullable, Column.unique)
})
const read = Q.select(items.columns).pipe(Q.from(items))
const strict = Checked.requireDeterministicOrder(items)
const unchecked = (apply: unknown, ...args: unknown[]) => Reflect.apply(apply as Function, undefined, args)

test("the strict option rejects repeated cursor terms while ordinary SQL stays valid", () => {
  const repeated = read.pipe(Q.orderBy(items.id), Q.orderBy(items.id, "desc"))
  expect(Pg.Renderer.make().render(repeated).sql).toContain('order by "items"."id" asc, "items"."id" desc')
  expect(() => unchecked(strict, repeated)).toThrow(TypeError)
  expect(() => unchecked(strict, read)).toThrow(TypeError)
  const unkeyed = Table.make("items", { id: Column.int() })
  const sameName = Q.select(unkeyed.columns).pipe(Q.from(unkeyed), Q.orderBy(unkeyed.id))
  expect(() => unchecked(strict, sameName)).toThrow(TypeError)
  expect(() => unchecked(Checked.requireDeterministicOrder(unkeyed), read.pipe(Q.orderBy(items.id)))).toThrow(TypeError)
  const unique = read.pipe(Q.orderBy(items.handle))
  expect(Object.is(unique.pipe(strict), unique)).toBe(true)
  expect(Q.analyze(unique).deterministicOrdering).toBe(true)
  const nullable = read.pipe(Q.orderBy(items.score))
  expect(Q.analyze(nullable).deterministicOrdering).toBe(false)
  expect(() => unchecked(strict, nullable)).toThrow(TypeError)
})

test("cursor values are validated in the local SQL order with engine-specific NULL placement", () => {
  const query = read.pipe(Q.orderBy(items.score, "desc"), Q.orderBy(items.id))
  const ordered = query.pipe(strict)
  expect(Object.is(ordered, query)).toBe(true)
  expect(Pg.Renderer.make().render(ordered).sql).toBe(Pg.Renderer.make().render(query).sql)
  expect(My.Renderer.make().render(ordered).sql).toBe(My.Renderer.make().render(query).sql)
  const cursor = Checked.pageCursor(ordered, "postgres", [null, 1])
  expect(cursor).toEqual([
    { column: "score", direction: "desc", nulls: "first", value: null },
    { column: "id", direction: "asc", nulls: undefined, value: 1 }
  ])
  expect(Object.isFrozen(cursor)).toBe(true)
  expect(Object.isFrozen(cursor[0])).toBe(true)
  expect(Checked.pageCursor(ordered, "mysql", [null, 1])[0].nulls).toBe("last")
  expect(Checked.pageCursor(ordered, "sqlite", [7, 1])[0].nulls).toBe("last")
  expect(() => unchecked(Checked.pageCursor, ordered, "sqlite", [1])).toThrow(TypeError)
  expect(() => unchecked(Checked.pageCursor, ordered, "sqlite", [1, null])).toThrow(TypeError)
  expect(() => unchecked(Checked.pageCursor, ordered, "sqlite", ["1", 1])).toThrow(TypeError)
  expect(() => unchecked(Checked.pageCursor, read, "sqlite", [])).toThrow(TypeError)
})

test("SQLite returns a reproducible page for tied NULLs and an independently applied seek", () => {
  const db = Sq.Executor.make()
  const page = (plan: typeof read) => plan.pipe(Q.orderBy(items.score), Q.orderBy(items.id), Q.limit(2), strict)
  return Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(items))
    for (const [id, score] of [[4, 4], [3, null], [2, null], [1, 2]] as const) {
      yield* db.execute(Q.insert(items, { id, handle: String(id), score }))
    }
    const first = page(read)
    const result = yield* db.execute(first)
    expect(result.map(row => row.id)).toEqual([2, 3])
    const last = result[1]!
    const cursor = Checked.pageCursor(first, "sqlite", [last.score, last.id])
    expect(cursor[0].nulls).toBe("first")
    const next = read.pipe(
      Q.where(Q.or(Q.isNotNull(items.score), Q.gt(items.id, cursor[1].value))),
      Q.orderBy(items.score), Q.orderBy(items.id), Q.limit(2), strict
    )
    expect((yield* db.execute(next)).map(row => row.id)).toEqual([1, 4])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})

test("proofs stay scoped to one table and require the full, immediate key", () => {
  const source = Table.make("pairs", { owner: Column.int(), label: Column.text() }).pipe(
    Table.primaryKey(t => [t.owner, t.label])
  )
  const alias = Table.alias(source, "mine")
  const partial = Q.select(alias.columns).pipe(Q.from(alias), Q.orderBy(alias.owner))
  const check = Checked.requireDeterministicOrder(alias)
  expect(() => unchecked(check, partial)).toThrow(TypeError)
  const whole = partial.pipe(Q.orderBy(alias.label), check)
  expect(Checked.pageCursor(whole, "sqlite", [1, "a"])[1].column).toBe("label")
  expect(() => unchecked(Checked.requireDeterministicOrder(source), whole)).toThrow(TypeError)
  const joined = read.pipe(Q.leftJoin(alias, Q.eq(items.id, alias.owner)), Q.orderBy(items.id))
  expect(() => unchecked(strict, joined)).toThrow(TypeError)
  const codes = Table.make("codes", { code: Column.text() })
  const delayed = codes.pipe(Unique.make((t: typeof codes) => t.code).pipe(Pg.Unique.deferrable))
  const query = Q.select(delayed.columns).pipe(Q.from(delayed), Q.orderBy(delayed.code))
  expect(() => unchecked(Checked.requireDeterministicOrder(delayed), query)).toThrow(TypeError)
})

test("an immediate PostgreSQL NULLS NOT DISTINCT constraint excludes ties", () => {
  const codes = Table.make("codes", { code: Column.text().pipe(Column.nullable) })
  const unique = codes.pipe(Unique.make((t: typeof codes) => t.code).pipe(Pg.Unique.nullsNotDistinct))
  const plan = Q.select(unique.columns).pipe(Q.from(unique), Q.orderBy(unique.code), Checked.requireDeterministicOrder(unique))
  expect(Q.analyze(plan).deterministicOrdering).toBe(true)
  expect(Checked.pageCursor(plan, "postgres", [null])[0].nulls).toBe("last")
  expect(() => unchecked(Checked.pageCursor, plan, "mysql", [null])).toThrow(TypeError)
})
