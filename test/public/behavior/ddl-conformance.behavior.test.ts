import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { ddlScenarios } from "../conformance/ddl.js"
import { engines } from "../conformance/scenarios.js"

const forbidden = () => Effect.die(new Error("Unsupported statement reached the driver"))
const executors = {
  postgres: Pg.Executor.make({ driver: Pg.Executor.driver(forbidden) }),
  mysql: My.Executor.make({ driver: My.Executor.driver(forbidden) }),
  sqlite: Sq.Executor.make({ driver: Sq.Executor.driver(forbidden) })
}

for (const engine of engines) {
  const adapter = { postgres: Pg, mysql: My, sqlite: Sq }[engine]
  const renderer = adapter.Renderer.make()
  const executor: {
    execute(plan: never): Effect.Effect<unknown, unknown>
    prepare(plan: never): { readonly execute: Effect.Effect<unknown, unknown> }
  } = executors[engine]
  for (const name of Object.keys(ddlScenarios) as (keyof typeof ddlScenarios)[]) {
    const scenario = ddlScenarios[name]
    test(`${engine} DDL and transactions / ${name}`, () => {
      const analysis = Query.analyze(scenario.plan)
      const required: Query.SqlFeature[] = name === "transactionIsolation" ? ["transactionOptions", name]
        : name === "forwardGenerated" ? ["chainedGenerated", name] : [name]
      expect(analysis.requirements).toEqual(required)
      expect(analysis.dialects.includes(engine)).toBe(scenario.supported[engine])
      expect(analysis.parameters).toBe(0)
      // The runtime must also defend untyped callers.
      const plan = scenario.plan as never
      if (!scenario.supported[engine]) {
        expect(() => renderer.render(plan)).toThrow(Query.UnsupportedCapabilityError)
        expect(() => adapter.Compiler.compile(plan)).toThrow(Query.UnsupportedCapabilityError)
        for (const operation of [executor.execute(plan), executor.prepare(plan).execute]) {
          const failure = Effect.runSync(Effect.flip(operation))
          if (!(failure instanceof Query.UnsupportedCapabilityError)) throw failure
          expect(failure.dialect).toBe(engine)
          expect(required.some((feature) => feature === failure.feature)).toBe(true)
        }
        return
      }
      const expected = engine === "mysql" ? scenario.sql.replaceAll('"', "`") : scenario.sql
      for (const result of [renderer.render(plan), adapter.Compiler.compile(plan).bind()]) {
        expect(result.sql).toBe(expected)
        expect(result.params).toEqual([])
      }
    })
  }
}
