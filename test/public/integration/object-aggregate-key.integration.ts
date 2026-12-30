import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { Aggregate, Query as Q } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres } from "./helpers.ts"

test("PostgreSQL filters optional aggregate keys independently and retains null object values", () =>
  runPostgres(Effect.gen(function*() {
    const a = Q.values([{ id: 1, label: "one" }, { id: 2, label: "two" }]).pipe(Q.as("a"))
    const b = Q.values([{ id: 2, label: "b" }, { id: 3, label: "c" }]).pipe(Q.as("b"))
    const match = Q.eq(a.id, b.id)
    const byB = Pg.Function.jsonObjectAgg(b.id, a.label)
    const byA = Pg.Function.jsonbObjectAgg(a.id, b.label)
    const aPresent = Q.isNotNull(a.id)
    const bPresent = Q.isNotNull(b.id)
    const db = Pg.Executor.make()

    const left = Q.select({ values: byB }).pipe(Q.from(a), Q.leftJoin(b, match), Q.where(bPresent))
    expect(yield* db.execute(left)).toEqual([{ values: { "2": "two" } }])
    const filtered = Q.select({ values: byB.pipe(Aggregate.filter(bPresent)) }).pipe(Q.from(a), Q.leftJoin(b, match))
    expect(yield* db.prepare(filtered).execute).toEqual([{ values: { "2": "two" } }])
    const right = Q.select({ values: byA }).pipe(Q.from(a), Q.rightJoin(b, match), Q.where(aPresent))
    expect(yield* db.execute(right)).toEqual([{ values: { "2": "b" } }])
    const full = Q.select({
      a: byA.pipe(Aggregate.filter(aPresent)),
      b: byB.pipe(Aggregate.filter(bPresent))
    }).pipe(Q.from(a), Q.fullJoin(b, match))
    expect(yield* db.execute(full)).toEqual([{ a: { "1": null, "2": "b" }, b: { "2": "two", "3": null } }])
    const fallback = Q.select({
      values: Pg.Function.jsonObjectAgg(Q.coalesce(b.id, Q.literal(0)), a.label)
    }).pipe(Q.from(a), Q.leftJoin(b, match))
    expect(yield* db.execute(fallback)).toEqual([{ values: { "0": "one", "2": "two" } }])
  })))
