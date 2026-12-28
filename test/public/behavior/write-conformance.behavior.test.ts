import { describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { Column, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { engines, expectedSql, type Engine } from "../conformance/scenarios.js"
import * as Inspection from "effect-qb/inspection"
import { invalidMysqlWrites, writeScenarios } from "../conformance/writes.js"

const adapters = { postgres: Pg, mysql: My, sqlite: Sq }

test("MERGE distinguishes omitted predicates from false and SQL NULL on either action", () => {
  const target = Table.make("target", { id: Column.int() })
  const source = Table.make("source", { id: Column.int() })
  for (const predicate of [false, null, true]) {
    const plan = Query.merge(target, source, Query.eq(target.id, source.id), {
      whenMatched: { predicate, delete: true },
      whenNotMatched: { predicate, values: { id: source.id } }
    })
    const sql = Pg.Renderer.make().render(plan).sql
    expect(sql).toContain(`when matched and ${predicate} then delete`)
    expect(sql).toContain(`when not matched and ${predicate} then insert`)
  }
})

const unexpected = () => Effect.die(new Error("Unsupported mutation reached the driver"))
type Guarded = {
  execute(plan: never): Effect.Effect<unknown, unknown>
  prepare(plan: never): { readonly execute: Effect.Effect<unknown, unknown> }
}
const executors: Record<Engine, Guarded> = {
  postgres: Pg.Executor.make({ driver: Pg.Executor.driver(unexpected) }),
  mysql: My.Executor.make({ driver: My.Executor.driver(unexpected) }),
  sqlite: Sq.Executor.make({ driver: Sq.Executor.driver(unexpected) })
}

for (const engine of engines) {
  const adapter = adapters[engine]
  const renderer = adapter.Renderer.make()
  const executor = executors[engine]
  describe(`${engine} mutation conformance`, () => {
    for (const [feature, scenario] of Object.entries(writeScenarios)) {
      test(feature, () => {
        const report = Query.analyze(scenario.plan)
        expect(report.dialects.includes(engine)).toBe(scenario.supported[engine])
        expect([...report.requirements].sort()).toEqual([...scenario.requirements].sort())
        expect(report.capabilities).toContain("write")
        // Simulate an untyped caller even when the compiler disallows the plan.
        const plan = scenario.plan as never
        if (!scenario.supported[engine]) {
          expect(() => renderer.render(plan)).toThrow(Query.UnsupportedCapabilityError)
          expect(() => adapter.Compiler.compile(plan)).toThrow(Query.UnsupportedCapabilityError)
          for (const run of [executor.execute(plan), executor.prepare(plan).execute]) {
            const failure = Effect.runSync(Effect.flip(run))
            if (!(failure instanceof Query.UnsupportedCapabilityError)) throw failure
            expect(failure.dialect).toBe(engine)
            expect(scenario.requirements.some((required) => required === failure.feature)).toBe(true)
          }
          return
        }
        for (const query of [renderer.render(plan), adapter.Compiler.compile(plan).bind()]) {
          expect(query.sql).toBe(expectedSql(scenario, engine))
          expect(query.params).toEqual(scenario.params)
          expect(query.dialect).toBe(engine)
        }
      })
    }
  })
}

const invalidClauses = {
  joinedOrder: "mysqlMutationOrder",
  joinedLimit: "mysqlMutationLimit",
  orderThenJoin: "mysqlMutationOrder",
  limitThenJoin: "mysqlMutationLimit",
  multiOrder: "mysqlMutationOrder",
  multiLimit: "mysqlMutationLimit",
  fromLimit: "mysqlMutationLimit"
} as const satisfies Record<keyof typeof invalidMysqlWrites, Query.SqlFeature>

for (const name of Object.keys(invalidClauses) as Array<keyof typeof invalidClauses>) {
  test(`mysql rejects incompatible mutation clauses in ${name}`, () => {
    const plan = invalidMysqlWrites[name] as never
    const report = Query.analyze(plan)
    const feature = invalidClauses[name]
    expect(report.dialects).toEqual([])
    expect(Inspection.check(report, { dialect: "mysql" })).toEqual([{ reason: "unsupported", feature }])
    expect(() => My.Renderer.make().render(plan)).toThrow(Query.UnsupportedCapabilityError)
    expect(() => My.Compiler.compile(plan)).toThrow(Query.UnsupportedCapabilityError)
    for (const run of [executors.mysql.execute(plan), executors.mysql.prepare(plan).execute]) {
      expect(Effect.runSync(Effect.flip(run))).toMatchObject({
        _tag: "UnsupportedCapabilityError", dialect: "mysql", feature
      })
    }
  })
}
