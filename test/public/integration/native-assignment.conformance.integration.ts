import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Cast, Column, Query as Q, Table, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import { runMysql, runPostgres } from "./helpers.ts"

const token = "c81a4dea-bc4e-11ed-afa1-0242ac120002"
const targets = Table.make("qb_assignments", {
  id: Column.int().pipe(Column.primaryKey), label: Column.text(), token: Column.uuid(),
  count: Column.text().pipe(Column.schema(Schema.NumberFromString))
})
const source = Table.make("qb_incoming", { id: Column.int(), token: Column.text(), count: Column.text() })
const read = Q.select({ label: targets.label, token: targets.token, count: targets.count }).pipe(Q.from(targets))
const projected = { id: source.id, label: source.token, count: source.count }
const seed = Q.insert(source, { id: 1, token, count: "42" })

test("PostgreSQL assigns cast values, implicit literals and stored text without invoking the destination codec", () =>
  runPostgres(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Pg.Executor.make()
    yield* sql.unsafe("create temporary table qb_assignments(id int primary key, label text, token uuid, count text) on commit drop")
    yield* sql.unsafe("create temporary table qb_incoming(id int, token text, count text) on commit drop")
    yield* db.execute(seed)
    const copy = Q.select({ ...projected, token: Cast.to(source.token, Type.uuid()) }).pipe(Q.from(source))
    yield* db.execute(Q.insert(targets).pipe(Q.from(copy)))
    expect(yield* db.execute(read)).toEqual([{ label: token, token, count: 42 }])
    yield* db.execute(Q.update(targets, { token: Cast.to(targets.label, Type.uuid()), label: targets.token, count: 33 }))
    expect(yield* db.execute(read)).toEqual([{ label: token, token, count: 33 }])
    const literal = Q.select({ id: Q.literal(2), label: Q.literal("other"), token: Q.literal(token), count: Q.literal("47") })
    yield* db.execute(Q.insert(targets).pipe(Q.from(literal)))
    expect(yield* db.execute(read.pipe(Q.where(Q.eq(targets.id, 2))))).toEqual([{ label: "other", token, count: 47 }])
  }).pipe(Pg.Executor.withNormalizedTransaction)))

test("MySQL assigns text to its UUID storage column without a cast", () =>
  runMysql(My.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = My.Executor.make()
    yield* sql.unsafe("create temporary table qb_assignments(id int primary key, label text, token char(36), count text)")
    yield* sql.unsafe("create temporary table qb_incoming(id int, token text, count text)")
    yield* db.execute(seed)
    const copy = Q.select({ ...projected, token: source.token }).pipe(Q.from(source))
    yield* db.execute(Q.insert(targets).pipe(Q.from(copy)))
    yield* db.execute(Q.update(targets, { token: targets.label }))
    expect(yield* db.execute(read)).toEqual([{ label: token, token, count: 42 }])
  }))))
