import { expect, test } from "bun:test"
import { Cast, Query as Q, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import * as Effect from "effect/Effect"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { runMysql, runPostgres } from "./helpers.ts"

test("PostgreSQL promotes fractions in arithmetic and result branches before decoding", async () => {
  const source = Q.select({ n: Q.cast(3, Type.int()) }).pipe(Q.as("numbers"))
  const n = source.n
  const yes = Q.eq(n, 3)
  const plan = Q.select({
    plus: Q.add(n, 0.5), plusLeft: Q.add(0.5, n),
    minus: Q.subtract(n, 0.5), minusLeft: Q.subtract(0.5, n),
    times: Q.multiply(n, 0.5), timesLeft: Q.multiply(0.5, n),
    branch: Q.case().when(yes, 0.5).else(n),
    match: Q.match(n).when(2, n).else(0.5),
    literal: Q.case().when(yes, 1).else(2),
    or: Q.coalesce(Q.cast(null, Type.int()), 0.5),
    native: Cast.to(Q.cast(1.5, Pg.Type.float8()), Type.int()),
    checked: Pg.Function.divide(n, 2, { checked: true })
  }).pipe(Q.from(source))
  expect(await runPostgres(Pg.Executor.make().execute(plan))).toEqual([{
    plus: 3.5, plusLeft: 3.5, minus: 2.5, minusLeft: -2.5, times: 1.5, timesLeft: 1.5,
    branch: 0.5, match: 0.5, literal: 1, or: 0.5, native: 2, checked: 1.5
  }])
})

test("PostgreSQL preserves numeric array coercion and JSONB scalar conversion", async () => {
  const ints = Q.cast("{1,2}", Pg.Type.array(Pg.Type.int4()))
  const floats = Q.cast("{1.5,2.5}", Pg.Type.array(Pg.Type.float8()))
  const json = Pg.Jsonb.buildObject({ count: 3 })
  const plan = Q.select({
    explicit: Q.cast(ints, Pg.Type.array(Pg.Type.float8())),
    promoted: Q.coalesce(ints, floats),
    reverse: Q.coalesce(floats, ints),
    extracted: Q.cast(Pg.Jsonb.get(json, Pg.Jsonb.key("count")), Pg.Type.float8())
  })
  expect(await runPostgres(Pg.Executor.make().execute(plan))).toEqual([{
    explicit: [1, 2], promoted: [1, 2], reverse: [1.5, 2.5], extracted: 3
  }])
})

test("PostgreSQL resolves even an unreachable typed NULL before choosing the branch decoder", async () => {
  const yes = Q.eq(1, 1)
  const large = Q.cast(2, Pg.Type.int8())
  const typedNull = Q.cast(null, Pg.Type.float8())
  const plan = Q.select({
    chosen: Q.case().when(yes, large).else(typedNull),
    reverse: Q.case().when(yes, typedNull).else(large),
    coalesced: Q.coalesce(large, typedNull),
    fallback: Q.coalesce(typedNull, large)
  })
  expect(await runPostgres(Pg.Executor.make().execute(plan))).toEqual([{
    chosen: 2, reverse: null, coalesced: 2, fallback: 2
  }])
})

test("PostgreSQL supports xid equality and hash grouping, and retains duplicate JSON in UNION ALL", async () => {
  const source = Q.select({ id: Q.cast("1", Pg.Type.xid()) }).pipe(Q.as("xids"))
  const hashed = Q.select({ count: Q.count(source.id) }).pipe(
    Q.from(source), Q.where(Q.eq(source.id, source.id)), Q.groupBy(source.id)
  )
  const groups: readonly { readonly count: string }[] = await runPostgres(Pg.Executor.make().execute(hashed))
  expect(groups).toEqual([{ count: "1" }])
  const xid8 = Q.cast("2", Pg.Type.xid8())
  // The client has no binary xid8 codec. Keep the aggregates native and
  // return their results as text.
  const extrema = await runPostgres(Pg.Executor.make().execute(Q.select({
    low: Q.cast(Q.min(xid8), Type.text()), high: Q.cast(Q.max(xid8), Type.text())
  })))
  expect(extrema).toEqual([{ low: "2", high: "2" }])
  const doc = Q.select({ body: Q.cast('{"id":1}', Type.json()) })
  expect(await runPostgres(Pg.Executor.make().execute(Q.unionAll(doc, doc))))
    .toEqual([{ body: { id: 1 } }, { body: { id: 1 } }])
})

test("MySQL retains native division by zero and validates checked operands", async () => {
  const n = Q.cast(3, Type.int())
  const plan = Q.select({
    lowest: Q.min(n), highest: Q.max(n),
    sum: Q.add(0.5, n), branch: Q.case().when(Q.eq(n, 3), 0.5).else(n),
    quotient: My.Function.divide(n, 2, { checked: true }),
    zero: My.Function.divide(n, 0), zeroRemainder: My.Function.modulo(n, 0)
  })
  expect(await runMysql(My.Executor.make().execute(plan))).toEqual([{
    lowest: 3, highest: 3, sum: 3.5, branch: 0.5, quotient: 1.5, zero: null, zeroRemainder: null
  }])
})

test("SQLite truncates a fractional remainder operand but preserves it in division", async () => {
  const n = Q.cast(3, Type.int())
  const plan = Q.select({
    lowest: Q.min(n), highest: Q.max(n),
    sum: Q.add(n, 0.5), branch: Q.case().when(Q.eq(n, 3), 0.5).else(n),
    fallback: Sq.Function.coalesce(Q.cast(null, Sq.Type.double()), 1),
    quotient: Sq.Function.divide(n, 0.5, { checked: true }),
    zero: Sq.Function.divide(n, 0), zeroRemainder: Sq.Function.modulo(n, 0.5)
  })
  const rows = await Effect.runPromise(Sq.Executor.make().execute(plan).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(rows).toEqual([{ lowest: 3, highest: 3, sum: 3.5, branch: 0.5, fallback: 1, quotient: 6, zero: null, zeroRemainder: null }])
})
