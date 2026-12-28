import { deepStrictEqual } from "node:assert"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import type { Statement } from "effect-qb"
import { create, isSupported, scenarios, seed, type Engine, type lookup, type Supported } from "./scenarios.js"

type Read = Effect.Effect<readonly unknown[], unknown, SqlClient.SqlClient>

// Use independent SQL fixtures. Exercise the same cases under Bun and packed Node.
export const exercise = <D extends Engine>(
  engine: D,
  executions: (scenario: Supported<D>) => { readonly direct: Read; readonly prepared: Read },
  find: (input: Statement.InputOf<typeof lookup>) => Read
) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* Effect.acquireUseRelease(
    sql.unsafe(create),
    () => Effect.gen(function*() {
      yield* sql.unsafe(seed)
      deepStrictEqual(yield* find({ mark: "first?", id: 6 }), [{ mark: "first?", id: 6 }])
      deepStrictEqual(yield* find({ mark: "next", id: 1 }), [{ mark: "next", id: 1 }])

      for (const [name, scenario] of Object.entries(scenarios)) {
        if (!isSupported(scenario, engine)) continue
        // Always restore the fixtures so both modes see the same inputs, even for writes.
        for (const [mode, execute] of Object.entries(executions(scenario))) {
          yield* sql.unsafe("delete from qb_checks")
          yield* sql.unsafe(seed)
          const rows = yield* execute
          deepStrictEqual(rows, scenario.rows, `${engine}: ${name} (${mode})`)
        }
      }
    }),
    () => sql.unsafe("drop table qb_checks").pipe(Effect.orDie)
  )
})
