import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Checked, Column, Executor, Query as Q, Statement, Table, Unique } from "effect-qb"
import * as SQLite from "effect-qb/sqlite"
import * as Pg from "effect-qb/postgres"
import { unsafeAny } from "../../helpers/unsafe.ts"

const keys = Table.make("keys", { id: Column.int().pipe(Column.primaryKey), optional: Column.int().pipe(Column.nullable) })
const child = Table.alias(keys, "child")
const ids = Q.select({ id: keys.id }).pipe(Q.from(keys))
const one = Q.select({ value: Q.literal(1) })
const none = one.pipe(Q.where(false))
const values = Q.select({
  scalar: Checked.strictScalar(one),
  empty: Checked.strictScalar(none),
  member: Q.inSubquery(keys.id, ids),
  optional: Q.inSubquery(keys.optional, ids),
  missing: Q.inSubquery(child.id, ids),
  emptySet: Q.inSubquery(child.id, ids.pipe(Q.limit(0)))
}).pipe(Q.from(keys), Q.leftJoin(child, Q.eq(child.id, 3)))

test("the scalar and IN projection schemas follow row counts and the resolved join scope", () => {
  const accepts = Schema.is(Q.resultSchema(values))
  const row = { scalar: 1, empty: null, member: true, optional: null, missing: null, emptySet: false }
  expect(accepts(row)).toBe(true)
  for (const key of ["scalar", "member", "emptySet"]) {
    expect(accepts({ ...row, [key]: null })).toBe(false)
  }
  expect(accepts({ ...row, empty: 1 })).toBe(false)
})

test("one-row, zero-row and null-extended results reach the SQLite executor", () =>
  Effect.runPromise(Effect.gen(function*() {
    const db = SQLite.Executor.make()
    yield* db.execute(Q.createTable(keys))
    yield* db.execute(Q.insert(keys, { id: 1, optional: null }))
    const row = yield* db.execute(values).pipe(Executor.exactlyOne)
    expect(row).toEqual({ scalar: 1, empty: null, member: true, optional: null, missing: null, emptySet: false })
    expect(yield* db.execute(one).pipe(Executor.exactlyOne)).toEqual({ value: 1 })
    expect(yield* db.execute(ids.pipe(Q.limit(0)))).toEqual([])
    expect(yield* db.execute(Q.delete(keys))).toEqual([])
    const count = Q.select({ n: Q.count(keys.id) }).pipe(Q.from(keys), Q.where(false))
    expect(yield* db.execute(Q.select({ n: Checked.strictScalar(count) }))).toHaveLength(1)
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

const account = Table.make("accounts", { org: Column.int(), login: Column.text().pipe(Column.nullable), id: Column.int() })
  .pipe(Unique.make(a => [a.org, a.login]))
const matches = Q.select({ id: account.id }).pipe(Q.from(account), Q.where(Q.eq(account.org, 1)))
const login = matches.pipe(Q.where(Q.eq("bob", account.login)))
const single = Q.values([{ id: 1 }]).pipe(Q.as("single"))
const pair = Q.values([{ id: 1 }, { id: 2 }]).pipe(Q.as("pair"))
const singleRow = Q.select({ id: single.id }).pipe(Q.from(single))
const twoRows = Q.select({ id: pair.id }).pipe(Q.from(pair))
const first = Q.unionAll(none, one)
const both = Q.unionAll(one, one)

test("strict scalar subqueries verify full key lookups and explicit reductions without changing SQL", () => {
  const sql = SQLite.Renderer.make().render(Q.select({ id: Checked.strictScalar(login) })).sql
  expect(sql.toLowerCase()).not.toContain("limit")
  expect(() => Checked.strictScalar(ids.pipe(Q.where(Q.eq(keys.id, 2))))).not.toThrow()
  expect(() => Checked.strictScalar(singleRow)).not.toThrow()
  expect(() => Checked.strictScalar(first)).not.toThrow()
  const assertOne = unsafeAny(Checked.strictScalar)
  for (const plan of [
    ids, matches, matches.pipe(Q.where(Q.in(account.login, "bob", "sue"))),
    matches.pipe(Q.where(Q.isNotDistinctFrom(account.login, null))),
    ids.pipe(Q.where(Q.or(Q.eq(keys.id, 1), Q.eq(keys.id, 2)))),
    ids.pipe(Q.where(Q.eq(keys.id, 1)), Q.crossJoin(child)),
    Q.select({ id: Q.literal(1) }).pipe(Q.from(keys), Q.having(Q.literal(true))),
    Q.select({ n: Pg.Function.call("generate_series", 1, 2) }), twoRows, both
  ]) expect(() => assertOne(plan)).toThrow(/at most one row/)
})

test("scalar schema nullability includes set operations, VALUES, and offsets", () => {
  const scalar = Q.select({
    viaSet: Checked.strictScalar(first),
    viaValues: Checked.strictScalar(singleRow),
    negative: Checked.strictScalar(one.pipe(Q.limit(-1), Q.offset(-1))),
    skipped: Checked.strictScalar(one.pipe(Q.limit(1), Q.offset(1))),
    byKey: Checked.strictScalar(login)
  })
  const accepts = Schema.is(Q.resultSchema(scalar))
  const row = { viaSet: 1, viaValues: 1, negative: 1, skipped: null, byKey: null }
  expect(accepts(row)).toBe(true)
  for (const key of ["viaSet", "viaValues", "negative"]) expect(accepts({ ...row, [key]: null })).toBe(false)
  expect(accepts({ ...row, skipped: 1 })).toBe(false)
})

test("SQLite delivers empty writes, preserved rows and cardinality errors through prepared and direct execution", () =>
  Effect.runPromise(Effect.gen(function*() {
    const db = SQLite.Executor.make()
    yield* db.execute(Q.createTable(keys))
    yield* db.execute(Q.insert(keys, { id: 1, optional: null }))
    const find = Statement.make({ id: keys.id }, ({ id }) =>
      Q.select({ id: Checked.strictScalar(ids.pipe(Q.where(Q.eq(keys.id, id)))) }))
    expect(yield* db.prepare(find).execute({ id: 1 })).toEqual([{ id: 1 }])
    expect(yield* db.prepare(find).execute({ id: 2 })).toEqual([{ id: null }])
    const remove = Statement.make({ id: keys.id }, ({ id }) => Q.delete(keys).pipe(Q.where(Q.eq(keys.id, id))))
    expect(yield* db.prepare(remove).execute({ id: 1 })).toEqual([])
    expect(yield* db.execute(one.pipe(Q.limit(-1), Q.offset(-1)))).toEqual([{ value: 1 }])
    expect(yield* db.execute(one.pipe(Q.limit(-1), Q.offset(1)))).toEqual([])
    expect(yield* db.execute(Q.select({ value: Checked.strictScalar(first) }))).toEqual([{ value: 1 }])
    expect((yield* db.execute(both).pipe(Executor.nonEmpty)).length).toBe(2)
    expect((yield* db.execute(one).pipe(Executor.atMostOne))._tag).toBe("Some")
    expect((yield* db.execute(none).pipe(Executor.atMostOne))._tag).toBe("None")
    const tooMany = yield* Effect.flip(db.execute(both).pipe(Executor.exactlyOne))
    expect(tooMany).toMatchObject({ _tag: "ResultCardinalityError", actual: 2 })
    const missing = yield* Effect.flip(db.execute(none).pipe(Executor.nonEmpty))
    expect(missing).toMatchObject({ _tag: "ResultCardinalityError", actual: 0 })
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

test("an aggregate belongs to the nearest query supplying one of its arguments", () => {
  const order = Q.select({ n: Q.literal(1) }).pipe(Q.from(keys), Q.orderBy(Q.count(keys.id)))
  const outer = Q.select({ n: Q.scalar(Q.select({ n: Q.count(keys.id) })) }).pipe(Q.from(keys))
  const local = Q.select({ n: Q.scalar(Q.select({ n: Q.count(child.id) }).pipe(Q.from(child))) }).pipe(Q.from(keys))
  expect(() => Checked.strictScalar(order)).not.toThrow()
  expect(() => Checked.strictScalar(outer)).not.toThrow()
  expect(() => unsafeAny(Checked.strictScalar)(local)).toThrow(/at most one row/)
  const suppressed = Q.select({ n: Q.count(keys.id) }).pipe(Q.from(keys), Q.having(false))
  const accepts = Schema.is(Q.resultSchema(Q.select({ n: Checked.strictScalar(suppressed) })))
  expect(accepts({ n: null })).toBe(true)
  expect(accepts({ n: 1 })).toBe(false)
})
