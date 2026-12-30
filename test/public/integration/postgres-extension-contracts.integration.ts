import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query as Q, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Search from "effect-qb/postgres/full-text"
import * as Hstore from "effect-qb/postgres/hstore"
import * as Ltree from "effect-qb/postgres/ltree"
import * as Postgis from "effect-qb/postgres/postgis"
import { runPostgres, withPostgresLock } from "./helpers.ts"

const db = Pg.Executor.make()
const rollback = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) => withPostgresLock(async () => {
  const finish = Symbol()
  const result = await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    yield* effect
    return yield* Effect.fail(finish)
  })).pipe(Effect.result))
  if (Result.isFailure(result) && result.failure !== finish) throw result.failure
  expect(Result.isFailure(result)).toBe(true)
})

test("typed ltree literals and closed hstore maps use native PostgreSQL operators", () => rollback(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("create extension if not exists ltree")
  yield* sql.unsafe("create extension if not exists hstore")
  const left = Hstore.fromEntries(["empty", ""], ["blank", null], ["key", "left"], ["__proto__", "safe"])
  const right = Hstore.fromEntries(["key", "first"], ["key", "last"], ["extra", "removed"])
  const merged = Hstore.remove(Hstore.merge(left, right), "extra")
  const [row] = yield* db.execute(Q.select({
    matches: Ltree.matches(Ltree.path("Top.Books"), Ltree.pattern("*.Books|Stories")),
    depth: Ltree.depth(Ltree.path("")),
    value: Hstore.get(merged, "key"),
    blank: Hstore.get(merged, "blank"),
    absent: Hstore.get(merged, "extra"),
    exists: Hstore.hasKey(merged, "blank"),
    gone: Hstore.hasKey(merged, "extra"),
    merged
  }))
  expect(row).toEqual({
    matches: true, depth: 0, value: "last", blank: null, absent: null, exists: true, gone: false,
    merged: { empty: "", blank: null, key: "last", ["__proto__"]: "safe" }
  })
})))

test("a configured generated vector is searched and ranked with the same parser", () => rollback(Effect.gen(function*() {
  const english = Search.config("english")
  const docs = Table.make("qb_strict_search", {
    title: Column.text(),
    terms: english.vectorColumn().pipe(Column.generated(english.toVector(Q.column("title", Type.text()))))
  })
  yield* db.execute(Q.createTable(docs))
  yield* db.execute(Q.insert(docs, { title: "Blue cats" }))
  const source = Q.select({ terms: docs.terms }).pipe(Q.from(docs), Q.as("source"))
  const query = english.plainQuery("cat")
  const [row] = yield* db.execute(Q.select({
    value: source.terms,
    score: english.rank(source.terms, query),
    match: english.matches(source.terms, query)
  }).pipe(Q.from(source)))
  expect(row?.value).toContain("'cat'")
  expect(row?.score).toBeGreaterThan(0)
  expect(row?.match).toBe(true)
})))

test("spatial columns enforce typmods and transformations retain dimensions", () => rollback(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("create extension if not exists postgis")
  const { geometry, geography } = Postgis.strict()
  const points = Table.make("qb_strict_spatial", {
    p: geometry.column({ srid: 4326, subtype: "Point", dimensions: "XYZ" })
  })
  yield* db.execute(Q.createTable(points))
  yield* db.execute(Q.insert(points, { p: "SRID=4326;POINT Z (0 0 1)" }))
  const projected = geometry.transform(points.p, 3857)
  const [row] = yield* db.execute(Q.select({
    source: geometry.srid(points.p),
    target: geometry.srid(projected),
    label: geometry.asText(projected),
    distance: geometry.distance(projected, geometry.point(3, 4, 3857)),
    geographic: geography.srid(geography.point(1, 2))
  }).pipe(Q.from(points)))
  expect(row).toEqual({ source: 4326, target: 3857, label: "POINT Z (0 0 1)", distance: 5, geographic: 4326 })
})))
