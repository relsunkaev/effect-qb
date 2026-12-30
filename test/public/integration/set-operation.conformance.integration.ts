import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Fragment, Query as Q, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

// These aliases are distinct on PostgreSQL but fold to the same name on
// SQLite and MySQL. Alignment uses private positions, never their spellings.
const rows = Q.values([{ id: 9, score: 3 }, { id: 2, score: 4 }]).pipe(Q.as("qb_aligned"))
const ordinal = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "never" })`1`
const ranked = Q.select({
  info: { score: Q.as(rows.score, "X") }, id: Q.as(rows.id, "x")
}).pipe(Q.from(rows), Q.orderBy(ordinal), Q.limit(1))
const empty = Q.select({ info: { score: Q.literal(null) }, id: Q.literal(0) })
const initial = Q.select({ id: Q.literal(1), info: { score: Q.literal(5) } })
const compound = Q.unionAll(initial, Q.unionAll(empty, ranked))
const reordered = Q.unionAll(initial, ranked)
const expected = [{ id: 1, info: { score: 5 } }, { id: 9, info: { score: 3 } }] as const
const byId = (a: { readonly id: number }, b: { readonly id: number }) => a.id - b.id
const nested = [{ id: 0, info: { score: null } }, ...expected] as const

test("PostgreSQL preserves ordinal order, LIMIT and nested operand paths", async () => {
  const db = Pg.Executor.make()
  expect([...(await runPostgres(db.execute(reordered)))].sort(byId)).toEqual([...expected])
  expect([...(await runPostgres(db.execute(compound)))].sort(byId)).toEqual([...nested])
})

test("MySQL preserves ordinal order, LIMIT and nested operand paths", async () => {
  const db = My.Executor.make()
  expect([...(await runMysql(db.execute(reordered)))].sort(byId)).toEqual([...expected])
  expect([...(await runMysql(db.execute(compound)))].sort(byId)).toEqual([...nested])
})

test("SQLite preserves ordinal order, LIMIT and nested operand paths", () =>
  Effect.runPromise(Effect.gen(function*() {
    const db = Sq.Executor.make()
    expect([...(yield* db.execute(reordered))].sort(byId)).toEqual([...expected])
    expect([...(yield* db.execute(compound))].sort(byId)).toEqual([...nested])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

test("PostgreSQL decodes the promoted representation even when only a typed NULL supplies it", async () => {
  const big = Q.select({ amount: Q.cast(2, Pg.Type.int8()), label: Q.literal("big") })
  const absent = Q.select({ label: Q.literal("absent"), amount: Q.cast(null, Pg.Type.float8()) })
  const promoted = Q.unionAll(big, absent)
  const source = promoted.pipe(Q.as("promoted"))
  const read = Q.select({ label: source.label, amount: source.amount }).pipe(Q.from(source), Q.orderBy(source.label))
  const db = Pg.Executor.make()
  const amounts = [{ label: "absent", amount: null }, { label: "big", amount: 2 }] as const
  expect(await runPostgres(db.execute(read))).toEqual([...amounts])
  expect([...(await runPostgres(db.execute(promoted)))].sort((a, b) => a.label.localeCompare(b.label))).toEqual([...amounts])
  expect(await runPostgres(db.execute(Q.except(big, absent)))).toEqual([amounts[1]])
  const single = Q.unionAll(
    Q.select({ amount: Q.cast(2, Pg.Type.int8()) }),
    Q.select({ amount: Q.cast(null, Pg.Type.float8()) }).pipe(Q.limit(0))
  )
  const scalar = Q.select({ amount: Q.coalesce(Q.scalar(single), Q.cast(1, Pg.Type.float8())) })
  expect(await runPostgres(db.execute(scalar))).toEqual([{ amount: 2 }])
})

test("PostgreSQL resolves all-NULL nested sets once another operand gives the column a type", async () => {
  const absent = Q.select({ id: Q.as(Q.literal(null), "result_id") })
  const unknown = Q.unionAll(absent, absent)
  const one = Q.select({ id: Q.literal(1) })
  const db = Pg.Executor.make()
  const expected = [{ id: null }, { id: null }, { id: 1 }] as const
  const left = Q.unionAll(unknown, one)
  const right = Q.unionAll(one, unknown)
  const sort = (a: { readonly id: number | null }, b: { readonly id: number | null }) =>
    (a.id ?? 0) - (b.id ?? 0)
  expect([...(await runPostgres(db.execute(left)))].sort(sort)).toEqual([...expected])
  expect([...(await runPostgres(db.execute(right)))].sort(sort)).toEqual([...expected])
})

const amount = Fragment.expression({ dbType: Type.text(), schema: Schema.NumberFromString, nullability: "never" })`'42'`
const amountRow = Q.select({ tag: Q.literal("a"), x: amount })
const labelRow = Q.select({ x: Q.literal("42"), tag: Q.literal("b") })
const input = Q.unionAll(amountRow, labelRow)
const source = input.pipe(Q.as("items"))
const report = Q.select({ ...source.columns }).pipe(Q.from(source), Q.orderBy(source.tag))
const decoded = [{ tag: "a", x: 42 }, { tag: "b", x: "42" }] as const

test("PostgreSQL distinguishes text and transformed numbers in the same set column", async () => {
  expect(await runPostgres(Pg.Executor.make().execute(report))).toEqual(decoded)
})
test("MySQL distinguishes text and transformed numbers in the same set column", async () => {
  expect(await runMysql(My.Executor.make().execute(report))).toEqual(decoded)
})
