import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Citext from "effect-qb/postgres/citext"
import * as FullText from "effect-qb/postgres/full-text"
import * as Hstore from "effect-qb/postgres/hstore"
import * as Tree from "effect-qb/postgres/ltree"
import * as Postgis from "effect-qb/postgres/postgis"
import * as Vector from "effect-qb/postgres/vector"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test.each(["qb_ext_arrays", "App.Data (É)"])("PostgreSQL writes and reads extension arrays outside the search path in %s", (name) =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const identifier = `"${name.replaceAll('"', '""')}"`
    yield* sql.unsafe(`create schema ${identifier}`)
    for (const extension of ["ltree", "hstore", "postgis", "vector", "citext"]) {
      yield* sql.unsafe(`create extension if not exists ${extension} with schema ${identifier}`)
    }
    const installed = yield* sql.unsafe<{ extname: string, nspname: string }>(
      "select extname, nspname from pg_extension join pg_namespace on extnamespace = pg_namespace.oid"
    )
    const schema = (name: string) => installed.find(entry => entry.extname === name)!.nspname
    yield* sql.unsafe("set local search_path = pg_catalog")
    const nullableItems = Pg.Column.array({ nullableElements: true })
    const hs = Hstore.make(schema("hstore"))
    const docs = Pg.Schema.make(name).table("docs", {
      paths: Tree.make(schema("ltree")).column().pipe(Pg.Column.array()),
      names: Citext.make(schema("citext")).column().pipe(nullableItems),
      labels: hs.column().pipe(nullableItems, Column.nullable),
      matrix: hs.column().pipe(nullableItems, Pg.Column.array()),
      terms: FullText.vectorColumn().pipe(nullableItems),
      locations: Postgis.make(schema("postgis")).geography.column().pipe(nullableItems),
      embeddings: Vector.make(schema("vector")).column(3).pipe(nullableItems)
    })
    const db = Pg.Executor.make()
    yield* db.execute(Query.createTable(docs))
    const escaped = { 'a,"\\': 'b=>{c},"\\', blank: null, literal: "NULL" }
    const data = {
      paths: ["A.B"],
      names: ["NULL", null, 'a,b{"\\}'],
      labels: [escaped, null, {}],
      matrix: [[escaped, null], [null, {}]],
      terms: ["cat", null],
      locations: ["POINT(1 2)", null],
      embeddings: [[1, 2, 3], null]
    }
    const saved = yield* db.execute(Query.insert(docs, data).pipe(Query.returning(docs.columns)))
    expect(saved).toEqual([{ ...data, terms: ["'cat'", null], locations: [expect.stringMatching(/^[0-9A-F]+$/), null] }])
    expect(yield* db.execute(Query.select(docs.columns).pipe(Query.from(docs)))).toEqual(saved)

    const previous = Query.lag(docs.locations, {
      spec: { orderBy: [{ value: docs.terms }] }, default: data.locations
    })
    expect(yield* db.execute(Query.select({ previous }).pipe(Query.from(docs)))).toEqual([{
      previous: saved[0]!.locations
    }])

    const update = db.prepare(Statement.make({ labels: docs.labels, matrix: docs.matrix }, ({ labels, matrix }) =>
      Query.update(docs, { labels, matrix }).pipe(Query.returning({ labels: docs.labels, matrix: docs.matrix }))))
    for (const labels of [[], [null, null], null, [escaped]]) {
      const patch = { labels, matrix: [[null, escaped], [escaped, null]] }
      expect(yield* update.execute(patch)).toEqual([patch])
    }
    yield* sql.unsafe(`drop schema ${identifier} cascade`)
  })))))
