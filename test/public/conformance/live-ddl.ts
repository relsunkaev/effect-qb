import { deepStrictEqual } from "node:assert"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { ddlScenarios as ddl } from "./ddl.js"
import type { Engine } from "./scenarios.js"

type Scenario = typeof ddl[keyof typeof ddl]
type Supported<D extends Engine> = Extract<Scenario, { readonly supported: Record<D, true> }>
type Execution = Effect.Effect<readonly unknown[], unknown, SqlClient.SqlClient>
const supported = <D extends Engine>(scenario: Scenario, engine: D): scenario is Supported<D> =>
  scenario.supported[engine]

// Pin START, the independent observation and rollback to the same physical connection.
const transaction = (engine: Engine, run: Execution, serializable: boolean) => Effect.scoped(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const connection = yield* sql.reserve
  yield* Effect.acquireUseRelease(
    run,
    (rows) => Effect.gen(function*() {
      deepStrictEqual(rows, [])
      if (engine === "postgres") {
        const setting = serializable ? "transaction_isolation" : "transaction_read_only"
        const result = yield* sql.unsafe(`select current_setting('${setting}') as actual`)
        deepStrictEqual(result, [{ actual: serializable ? "serializable" : "on" }])
      } else {
        // MySQL's session default does not reflect a one-transaction READ ONLY override.
        const rejected = yield* Effect.flip(sql.unsafe("insert into qb_ddl_parent (id) values (77)"))
        deepStrictEqual((rejected.reason.cause as { code?: string }).code, "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION")
      }
    }),
    () => sql.unsafe("rollback").pipe(Effect.orDie)
  ).pipe(Effect.provideService(sql.transactionService, [connection, 0]))
}))

export const exercise = <D extends Engine>(
  engine: D,
  executions: (scenario: Supported<D>) => { readonly direct: Execution; readonly prepared: Execution; readonly metadata: Execution }
) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const cleanup = Effect.gen(function*() {
    for (const name of ["child", "nullable", "unique", "primary", "identity", "array", "zero", "extended", "affinity", "default", "chain", "forward", "assignment", "parent"]) {
      yield* sql.unsafe(`drop table if exists qb_ddl_${name}`)
    }
  }).pipe(Effect.orDie)
  for (const mode of ["direct", "prepared", "metadata"] as const) {
    yield* Effect.acquireUseRelease(cleanup, () => Effect.gen(function*() {
      for (const [name, scenario] of Object.entries(ddl)) {
        if (!supported(scenario, engine)) continue
        if (mode === "metadata" && name !== "transactionOptions" && name !== "transactionIsolation") continue
        const run = executions(scenario)[mode]
        if (name === "transactionOptions" || name === "transactionIsolation") {
          yield* transaction(engine, run, name === "transactionIsolation")
          continue
        }
        if (name === "dropTableIfExists" && engine !== "mysql") yield* sql.unsafe("drop table qb_ddl_child")
        deepStrictEqual(yield* run, [], `${engine} ${mode} ${name}`)
        if (name.endsWith("Exists")) deepStrictEqual(yield* run, [], `${name} is idempotent`)
        if (name === "createTableIfNotExists") yield* sql.unsafe("insert into qb_ddl_parent (id) values (1)")
      }
    }), () => cleanup)
  }
})
