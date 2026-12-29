import * as assert from "node:assert/strict"
import { PgClient } from "@effect/sql-pg"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Stream from "effect/Stream"
import * as SqlClient from "effect/sql/SqlClient"
import * as Pg from "effect-qb/postgres"
import { ingest, merge, report } from "./bulk-report.js"

await Effect.runPromise(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("create temporary table sensor_readings (id int primary key, payload jsonb not null) on commit drop")
  const reading = (id: number, value: number) => ({ id, payload: { value } })
  const failed = Stream.make(reading(1, 1), reading(2, 2)).pipe(Stream.concat(Stream.fail("source failed")))
  const failure = yield* ingest(failed).pipe(Effect.flip)
  assert.equal(failure, "source failed")
  // A successful retry proves the previous batch rolled back. The final
  // partial batch must finish normally on each supported Effect version.
  yield* ingest(Stream.make(reading(1, 10), reading(2, 20), reading(3, 30)))
  const rows = yield* merge([reading(2, 21), reading(4, 40)])
  assert.deepEqual([...rows].sort((a, b) => a.id - b.id), [reading(2, 21), reading(4, 40)])
  const result = yield* Pg.Executor.make().prepare(report).execute
  assert.deepEqual(result, [{
    ids: [4, 3, 2, 1], stored: [{ value: "40" }, { value: "30" }, { value: "21" }], median: 2.5
  }])
}).pipe(
  Pg.Executor.withNormalizedTransaction,
  Effect.provide(PgClient.layer({ url: Redacted.make(process.env.EFFECT_DB_SMOKE_POSTGRES_URL!) }))
))
