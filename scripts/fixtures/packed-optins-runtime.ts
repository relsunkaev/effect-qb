import * as assert from "node:assert/strict"
import { SqliteClient } from "@effect/sql-sqlite-node"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Query } from "effect-qb"
import * as Errors from "effect-qb/errors"
import * as JsonSchema from "effect-qb/postgres/json-schema"
import * as Sq from "effect-qb/sqlite"
import { authors, byId, profiles, report, strict } from "./optins.js"

assert.deepEqual(report.diagnostics.find(d => d.code === "numberFromString")?.path, ["stored_qty"])
assert.equal((await Effect.runPromise(Effect.flip(strict))).reason, "lossy")

// Effect 4.0 emits integer without the bounds enforced by its decoder.
const integer = JsonSchema.derive(Schema.Int.annotate({ title: "Count" }))
const bounded = integer.schema.minimum === Number.MIN_SAFE_INTEGER && integer.schema.maximum === Number.MAX_SAFE_INTEGER
assert.equal(integer.diagnostics.length === 0, bounded)
assert.deepEqual(JsonSchema.derive(Schema.Finite.annotate({ title: "Price" })).diagnostics, [])

await Effect.runPromise(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const executor = Sq.Executor.make()
  yield* executor.execute(Query.createTable(authors))
  yield* executor.execute(Query.createTable(profiles))
  yield* executor.execute(Query.insert(authors).pipe(Query.from(Query.values([
    { id: 1, username: "one", email: "one@example.org" },
    { id: 2, username: "two", email: "two@example.org" }
  ]))))
  yield* executor.execute(Query.insert(profiles, { id: 1, bio: null }))
  const prepared = executor.prepare(byId)
  const read = (id: number) => prepared.execute({ id }).pipe(Sq.Executor.exactlyOne)
  assert.deepEqual(yield* read(1), { author: { id: 1, handle: "one" }, profile: { bio: null } })
  const duplicate = yield* Effect.gen(function*() {
    yield* sql.unsafe("insert into profiles (id) values (2)")
    yield* sql.unsafe("insert into profiles (id) values (1)")
  }).pipe(Sq.Executor.withNormalizedTransaction, Effect.flip)
  assert.ok(Errors.isUniqueViolation(duplicate))
  assert.deepEqual(yield* read(2), { author: { id: 2, handle: "two" }, profile: null })
}).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
