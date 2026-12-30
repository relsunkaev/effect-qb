import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Catalog from "effect-db/postgres/catalog"
import { Column, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Vector from "effect-qb/postgres/vector"
import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { execPostgres, runPostgres, withPostgresLock } from "./helpers.ts"

test("extension schema quoting matches PostgreSQL for every keyword", async () => {
  const keywords = await execPostgres<{ word: string, quoted: string }>(
    "select word, quote_ident(word) as quoted from pg_get_keywords()"
  )
  expect(keywords.length).toBeGreaterThan(0)
  for (const { word, quoted } of keywords) {
    expect(Vector.make(word).type().kind).toBe(`${quoted}.vector`)
  }
})

test("pgvector round-trips embeddings and orders neighbors with qualified distance operators", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_vector")
    yield* sql.unsafe("create extension if not exists vector with schema qb_vector")
    const [extension] = yield* sql.unsafe<{ name: string }>(
      "select nspname as name from pg_extension join pg_namespace on extnamespace = pg_namespace.oid where extname = 'vector'"
    )
    yield* sql.unsafe("set local search_path = pg_catalog")
    const vec = Vector.make(extension!.name)
    const docs = Pg.Schema.make("qb_vector").table("documents", {
      id: Column.int(),
      embedding: vec.column(3),
      optional: vec.column(3).pipe(Column.nullable)
    })
    const executor = Pg.Executor.make()
    yield* executor.execute(Query.createTable(docs))
    yield* executor.execute(Query.insert(docs, { id: 1, embedding: [1, 0, 0] }))
    yield* executor.execute(Query.insert(docs, { id: 2, embedding: [0, -2.5, 0] }))
    yield* sql.unsafe(`create index on qb_vector.documents using hnsw (embedding ${vec.operatorClass.cosine})`)
    const nearest = executor.prepare(Statement.make({ target: docs.embedding }, ({ target }) => {
      const distance = vec.cosineDistance(docs.embedding, target)
      return Query.select({ id: docs.id, embedding: docs.embedding, distance }).pipe(
        Query.from(docs), Query.orderBy(distance), Query.limit(1)
      )
    }))
    expect(yield* nearest.execute({ target: [1, 0, 0] })).toEqual([{ id: 1, embedding: [1, 0, 0], distance: 0 }])
    expect(yield* nearest.execute({ target: [0, -1, 0] })).toEqual([{ id: 2, embedding: [0, -2.5, 0], distance: 0 }])

    const source = Query.select(docs.columns).pipe(Query.from(docs), Query.where(Query.eq(docs.id, 1)), Query.as("selected"))
    const result = yield* executor.execute(Query.select({
      value: source.embedding,
      l2: vec.l2Distance(source.embedding, [1, 3, 4]),
      l1: vec.l1Distance(source.embedding, [1, 3, 4]),
      product: vec.innerProduct(source.embedding, [2, 0, 0]),
      negative: vec.negativeInnerProduct(source.embedding, [2, 0, 0]),
      zero: vec.cosineDistance(source.embedding, [0, 0, 0]),
      missing: vec.l2Distance(source.embedding, source.optional)
    }).pipe(Query.from(source)))
    expect(result).toEqual([{ value: [1, 0, 0], l2: 5, l1: 7, product: 2, negative: -2, zero: NaN, missing: null }])
    const extremes = Query.select({
      distance: vec.l2Distance([3e38], [-3e38]),
      negative: vec.negativeInnerProduct([3e38], [3e38])
    })
    expect(yield* executor.execute(extremes)).toEqual([{ distance: Infinity, negative: -Infinity }])
    const zero = vec.cosineDistance([0], [1])
    const json = Query.select({
      scores: Pg.Jsonb.buildObject({
        zero, finite: vec.l2Distance([1], [2]), positive: vec.l2Distance([3e38], [-3e38]),
        negative: vec.negativeInnerProduct([3e38], [3e38])
      }),
      values: Pg.Function.jsonbAgg(zero)
    })
    expect(yield* executor.execute(json)).toEqual([{
      scores: { zero: "NaN", finite: 1, positive: "Infinity", negative: "-Infinity" },
      values: ["NaN"]
    }])
    yield* sql.unsafe("drop schema qb_vector cascade")
  })))))

test.each(["qb_vector_types", 'My.Tools "Box"', "select"])(
  "vector dimensions and index classes survive catalog qualification and snapshots in %s", (schema) =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const identifier = `"${schema.replaceAll('"', '""')}"`
    yield* sql.unsafe(`create schema ${identifier}`)
    yield* sql.unsafe(`create extension vector with schema ${identifier}`)
    const app = Pg.Schema.make("qb_vector_catalog")
    const catalog = <S extends string>(vec: Vector.Vector<S>, dimensions = 3, op: string = vec.operatorClass.cosine) =>
      Pg.Metadata.fromDiscoveredValues([app.table("documents", {
        value: vec.column(dimensions).pipe(Pg.Column.index({ method: "hnsw", operatorClass: op })),
        other: vec.column()
      })])
    const vector = Vector.make(schema)
    const desired = catalog(vector)
    const inspect = introspectPostgresSchema({ schemas: [app.schemaName] })
    for (const change of planPostgresSchemaDiff(desired, yield* inspect).safeChanges) yield* sql.unsafe(change.sql!)
    yield* sql.unsafe(`set local search_path = pg_catalog, ${identifier}`)
    const snapshot = Catalog.fromModel(yield* inspect)
    const visible = Catalog.toModel(Catalog.decode(Catalog.encode(snapshot)))
    expect(planPostgresSchemaDiff(desired, visible).changes).toEqual([])
    expect(planPostgresSchemaDiff(catalog(Vector.make()), visible).changes).toEqual([])
    expect(planPostgresSchemaDiff(catalog(vector, 4), visible).manualChanges).toHaveLength(1)
    expect(planPostgresSchemaDiff(catalog(vector, 3, vector.operatorClass.l2), visible).changes.map(c => c.kind))
      .toEqual(["dropIndex", "createIndex"])
    const changedTypeAndIndex = ["createIndex", "dropIndex", "manual", "manual"] satisfies
      ReturnType<typeof planPostgresSchemaDiff>["changes"][number]["kind"][]
    expect(planPostgresSchemaDiff(catalog(Vector.make("elsewhere")), visible).changes.map(c => c.kind).sort())
      .toEqual(changedTypeAndIndex)
    yield* sql.unsafe("set local search_path = pg_catalog")
    const hidden = yield* inspect
    expect(planPostgresSchemaDiff(desired, hidden).changes).toEqual([])
    expect(planPostgresSchemaDiff(catalog(Vector.make()), hidden).changes.map(c => c.kind).sort())
      .toEqual(changedTypeAndIndex)
    yield* sql.unsafe("drop schema qb_vector_catalog cascade")
    yield* sql.unsafe(`drop schema ${identifier} cascade`)
  })))))
