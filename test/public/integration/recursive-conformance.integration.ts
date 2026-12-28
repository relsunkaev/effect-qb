import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import { Function, Query as Q } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

const sequence = Q.withRecursive(Q.select({ n: Q.literal(1) }), "seq", self =>
  Q.select({ n: Function.add(self.n, 1) }).pipe(
    Q.from(self), Q.where(Q.lt(self.n, 3))
  )
)
const query = Q.select({ n: sequence.n }).pipe(Q.from(sequence), Q.orderBy(sequence.n))
const expected = [{ n: 1 }, { n: 2 }, { n: 3 }]

test("PostgreSQL recursive reference", () => withPostgresLock(async () => {
  expect(await runPostgres(Pg.Executor.make().execute(query))).toEqual(expected)
}))

test("MySQL recursive reference", async () => {
  expect(await runMysql(My.Executor.make().execute(query))).toEqual(expected)
})

test("SQLite recursive reference", async () => {
  const program = Sq.Executor.make().execute(query).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
  expect(await Effect.runPromise(program)).toEqual(expected)
})
