import { describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { engines, expectedSql, lookup, scenarios, type Engine } from "../conformance/scenarios.js"

const adapters = { postgres: Pg, mysql: My, sqlite: Sq }
const unexpected = () => Effect.die(new Error("Unsupported SQL reached the driver"))
const executors: Record<Engine, { execute: (plan: never) => Effect.Effect<unknown, unknown> }> = {
  postgres: Pg.Executor.make({ driver: Pg.Executor.driver(unexpected) }),
  mysql: My.Executor.make({ driver: My.Executor.driver(unexpected) }),
  sqlite: Sq.Executor.make({ driver: Sq.Executor.driver(unexpected) })
}

for (const engine of engines) {
  const adapter = adapters[engine]
  const renderer = adapter.Renderer.make()
  const executor = executors[engine]

  describe(`${engine} query conformance`, () => {
    test("binds names in SQL order independently for each use", () => {
      const compiled = adapter.Compiler.compile(lookup)
      const first = compiled.bind({ mark: "first?", id: 6 })
      const second = compiled.bind({ mark: "next", id: 1 })
      expect(first.params).toEqual([6, "first?"])
      expect(second.params).toEqual([1, "next"])
      expect(first.sql).toBe(second.sql)
      expect(first.projection).toBe(second.projection)
    })

    for (const [name, scenario] of Object.entries(scenarios)) {
      test(name, () => {
        const analysis = Query.analyze(scenario.plan)
        expect(analysis.dialects.includes(engine)).toBe(scenario.supported[engine])
        expect([...analysis.requirements].sort()).toEqual([...scenario.requirements].sort())
        // Intentionally bypass static legality to test defenses for JavaScript callers.
        const plan = scenario.plan as never
        if (!scenario.supported[engine]) {
          expect(() => renderer.render(plan)).toThrow(Query.UnsupportedCapabilityError)
          const failure = Effect.runSync(Effect.flip(executor.execute(plan)))
          if (!(failure instanceof Query.UnsupportedCapabilityError)) throw failure
          expect(failure.dialect).toBe(engine)
          expect(scenario.requirements.some((feature) => feature === failure.feature)).toBe(true)
          return
        }
        const query = renderer.render(plan)
        expect(query.sql).toBe(expectedSql(scenario, engine))
        expect(query.params).toEqual(scenario.params)
        expect(query.dialect).toBe(engine)
        const valid = Schema.is(Query.resultSchema(scenario.plan))
        for (const row of scenario.rows) expect(valid(row)).toBe(true)
      })
    }
  })
}
