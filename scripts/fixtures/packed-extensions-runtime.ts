import * as assert from "node:assert/strict"
import { PgClient } from "@effect/sql-pg"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as SqlClient from "effect/sql/SqlClient"
import { Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { places, search } from "./extensions.js"

// Only run against the disposable Compose database. Keep the installation
// schema off search_path to exercise the qualified operators and types.
await Effect.runPromise(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("create schema packed_search")
  for (const extension of ["vector", "hstore", "ltree", "postgis"]) {
    yield* sql.unsafe(`create extension ${extension} with schema packed_search`)
  }
  yield* sql.unsafe("set local search_path = pg_catalog")
  const db = Pg.Executor.make()
  yield* db.execute(Query.createTable(places))
  const cafe = {
    title: "Coffee house",
    embedding: [1, 0, 0],
    labels: { en: "Café", fr: null },
    category: "Food.Coffee",
    position: "SRID=4326;POINT(-71 42)"
  }
  yield* Pg.Executor.insertMany(places, [
    cafe, { ...cafe, category: "Retail.Coffee" },
    { ...cafe, position: "SRID=4326;POINT(-71 41)" }
  ])
  const rows = yield* db.execute(search("coffee"))
  assert.equal(rows.length, 1)
  const { score, ...result } = rows[0]!
  assert.ok(score > 0)
  assert.deepEqual(result, {
    title: cafe.title, embedding: cafe.embedding, category: cafe.category, label: "Café", distance: 0
  })
  assert.deepEqual(yield* db.execute(search("bakery")), [])
  yield* sql.unsafe("drop schema packed_search cascade")
}).pipe(
  Pg.Executor.withNormalizedTransaction,
  Effect.provide(PgClient.layer({ url: Redacted.make(process.env.EFFECT_DB_SMOKE_POSTGRES_URL!) }))
))
