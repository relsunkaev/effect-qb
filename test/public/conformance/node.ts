import { SqliteClient } from "@effect/sql-sqlite-node"
import * as Effect from "effect/Effect"
import { Executor } from "effect-qb/sqlite"
import { exercise } from "./live.js"
import { lookup } from "./scenarios.js"

const executor = Executor.make()
const run = exercise("sqlite", ({ plan }) => executor.execute(plan), executor.prepare(lookup).execute)
await Effect.runPromise(run.pipe(
  Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
))
console.log("Packed Node SQLite query conformance passed")
