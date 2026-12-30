import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Hstore from "effect-qb/postgres/hstore"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL round-trips hstore values and distinguishes null entries from absent keys", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_hstore")
    yield* sql.unsafe("create extension if not exists hstore with schema qb_hstore")
    const [extension] = yield* sql.unsafe<{ name: string }>(
      "select nspname as name from pg_extension join pg_namespace on extnamespace = pg_namespace.oid where extname = 'hstore'"
    )
    yield* sql.unsafe("set local search_path = pg_catalog")
    const hs = Hstore.make(extension!.name)
    const items = Pg.Schema.make("qb_hstore").table("items", {
      labels: hs.column(),
      other: hs.column().pipe(Column.nullable)
    })
    const db = Pg.Executor.make()
    yield* db.execute(Query.createTable(items))
    const key = 'key "a", => \\'
    const labels = {
      [key]: "O'Brien\t🌲\n \\ ?", color: "red", blank: null, literal: "NULL",
      ["__proto__"]: "a key", constructor: null, "": ""
    }
    const insert = Query.insert(items, { labels }).pipe(Query.returning({ labels: items.labels }))
    expect(yield* db.execute(insert)).toEqual([{ labels }])

    const probe = Query.select({
      value: hs.get(items.labels, key),
      missing: hs.get(items.labels, "missing"),
      hasMissing: hs.hasKey(items.labels, "missing"),
      blank: hs.get(items.labels, "blank"),
      hasBlank: hs.hasKey(items.labels, "blank"),
      contains: hs.contains(items.labels, { blank: null, literal: "NULL" }),
      other: hs.hasKey(items.other, "blank"),
      nested: Pg.Jsonb.buildObject({ labels: items.labels })
    }).pipe(Query.from(items))
    expect(yield* db.execute(probe)).toEqual([{
      value: labels[key], missing: null, hasMissing: false, blank: null, hasBlank: true,
      contains: true, other: null, nested: { labels }
    }])

    const subquery = Query.select({ labels: items.labels }).pipe(Query.from(items), Query.as("projected"))
    const read = Query.select({
      labels: subquery.labels, value: hs.get(subquery.labels, "color")
    }).pipe(Query.from(subquery), Query.where(hs.hasKey(subquery.labels, "blank")))
    expect(yield* db.execute(read)).toEqual([{ labels, value: "red" }])

    const update = db.prepare(Statement.make({ patch: items.labels }, ({ patch }) =>
      Query.update(items, { labels: hs.remove(hs.merge(items.labels, patch), key) }).pipe(
        Query.where(hs.hasKey(items.labels, "color")),
        Query.returning({ labels: items.labels })
      )
    ))
    const { [key]: _, ...rest } = labels
    const expected = { ...rest, color: "blue", size: "L" }
    expect(yield* update.execute({ patch: { color: "blue", size: "L" } })).toEqual([{ labels: expected }])
    expect(yield* update.execute({ patch: {} })).toEqual([{ labels: expected }])
    yield* sql.unsafe("drop schema qb_hstore cascade")
  })))))
