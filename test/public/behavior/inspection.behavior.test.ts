import { describe, expect, test } from "bun:test"
import { Column, Query, Table } from "effect-qb"
import * as Effect from "effect/Effect"
import * as Sqlite from "effect-qb/sqlite"
import * as Inspection from "effect-qb/inspection"
import * as Trigram from "effect-qb/postgres/trigram"

const words = Table.make("words", { id: Column.int(), term: Column.text() })
const insert = Query.insert(words, { id: 1, term: "private" }).pipe(Query.returning({ id: words.id }))
const select = Query.select({ term: words.term }).pipe(Query.from(words))

describe("deployment requirements", () => {
  test("blocks unsupported SQL before a prepared executor can contact the driver", async () => {
    let calls = 0
    const driver = Sqlite.Executor.driver(() => {
      calls++
      return Effect.succeed([])
    })
    const executor = Sqlite.Executor.make({ driver }).pipe(
      Sqlite.Executor.withPolicy(Inspection.allows({ dialect: "sqlite", serverVersion: [3, 34] }), "deployment")
    )
    expect(await Effect.runPromise(Effect.flip(executor.prepare(insert).execute))).toEqual({
      _tag: "QueryPolicyError", policy: "deployment", statement: "insert"
    })
    expect(calls).toBe(0)
    await Effect.runPromise(executor.execute(select))
    expect(calls).toBe(1)
  })

  test("checks version boundaries and distinguishes unsupported from disabled", () => {
    const analysis = Query.analyze(insert)
    expect(Inspection.check(analysis, { dialect: "sqlite", serverVersion: [3, 34, 99] })).toEqual([
      { reason: "version", feature: "returning", minimum: [3, 35] }
    ])
    expect(Inspection.allows({ dialect: "sqlite", serverVersion: [3, 35] })(analysis)).toBe(true)
    expect(Inspection.check(analysis, { dialect: "mysql" })).toEqual([{ reason: "unsupported", feature: "returning" }])
    expect(Inspection.check(analysis, { dialect: "postgres", disabledFeatures: ["returning"] })).toEqual([
      { reason: "disabled", feature: "returning" }
    ])
    expect(() => Inspection.check(analysis, { dialect: "sqlite", serverVersion: [3, NaN] })).toThrow(RangeError)
  })

  test("checks installed extensions across derived sources without exposing values", () => {
    const matches = select.pipe(Query.where(Trigram.matches(words.term, "private")), Query.with("matches"))
    const analysis = Inspection.analyze(Query.select({ term: matches.term }).pipe(Query.from(matches)))
    expect(JSON.stringify(analysis)).not.toContain("private")
    expect(Inspection.check(analysis, { dialect: "postgres" })).toEqual([])
    expect(Inspection.check(analysis, { dialect: "postgres", extensions: [] })).toEqual([
      { reason: "extension", missing: "pg_trgm" }
    ])
    expect(Inspection.allows({ dialect: "postgres", extensions: ["pg_trgm"] })(analysis)).toBe(true)
    expect(Inspection.allows({ dialect: "sqlite" })(analysis)).toBe(false)
  })

  test("preserves the distinction between UNION and later set operators", () => {
    const supports = Inspection.allows({ dialect: "mysql", serverVersion: [8, 0, 30] })
    expect(supports(Query.analyze(Query.union(select, select)))).toBe(true)
    expect(supports(Query.analyze(Query.intersect(select, select)))).toBe(false)
    expect(Inspection.allows({ dialect: "mysql", serverVersion: [8, 0, 31] })(Query.analyze(Query.except(select, select)))).toBe(true)
  })
})
