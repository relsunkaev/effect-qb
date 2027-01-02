import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { Checked, Column, Query as Q, Table } from "effect-qb"
import * as Relation from "effect-qb/relations"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres } from "./helpers.ts"

const targets = Table.make("qb_checked_targets", {
  id: Column.int().pipe(Column.primaryKey), score: Column.int()
})
const scores = Table.make("qb_checked_scores", {
  id: Column.int().pipe(Column.primaryKey), score: Column.int()
})
const scoresFor = Relation.checkedOne({ from: targets, to: scores, on: Q.eq(targets.id, scores.id) })
const read = Q.select({ id: targets.id, value: targets.score, source: scores.score }).pipe(
  Q.from(targets), Checked.connectedJoin("left", scoresFor.to, scoresFor.on), Q.orderBy(targets.id)
)
const change = Q.update(targets, { score: scores.score })
const update = change.pipe(Q.from(scores), Q.where(scoresFor.on), Checked.requireSingleSource)
const joined = change.pipe(Checked.connectedJoin("inner", scores, scoresFor.on), Checked.requireSingleSource)
const merge = Q.merge(targets, scores, scoresFor.on, {
  whenMatched: { update: { score: scores.score } }
}).pipe(Checked.requireSingleSource)

const exercise = (
  write: Effect.Effect<unknown, unknown, SqlClient.SqlClient>,
  rows: Effect.Effect<Q.ResultRows<typeof read>, unknown, SqlClient.SqlClient>
) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const result = yield* Effect.result(sql.withTransaction(Effect.gen(function*() {
    yield* sql.unsafe("create temporary table qb_checked_targets (id integer primary key, score integer not null)")
    yield* sql.unsafe("create temporary table qb_checked_scores (id integer primary key, score integer not null)")
    yield* sql.unsafe("insert into qb_checked_targets values (1, 0), (2, 0), (3, 0)")
    yield* sql.unsafe("insert into qb_checked_scores values (2, 7), (1, 6)")
    yield* write
    expect(yield* rows).toEqual([
      { id: 1, value: 6, source: 6 },
      { id: 2, value: 7, source: 7 },
      { id: 3, value: 0, source: null }
    ])
    return yield* Effect.fail("rollback" as const)
  })))
  expect(Result.isFailure(result) && result.failure).toBe("rollback")
})

test("PostgreSQL executes checked UPDATE FROM and MERGE against an immediate key", async () => {
  const db = Pg.Executor.make()
  await runPostgres(exercise(db.execute(update), db.execute(read)))
  await runPostgres(exercise(db.execute(merge), db.execute(read)))
})

test("MySQL executes the checked joined update", () => {
  const db = My.Executor.make()
  return runMysql(exercise(db.execute(joined), db.execute(read)))
})

test("SQLite executes the checked UPDATE FROM", () => {
  const db = Sq.Executor.make()
  return Effect.runPromise(exercise(db.execute(update), db.execute(read)).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
})
