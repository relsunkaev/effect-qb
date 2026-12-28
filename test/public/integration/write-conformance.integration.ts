import { test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

import { exercise } from "../conformance/live-write.js"

test("PostgreSQL applies supported writes in direct and prepared execution", () => {
  const db = Pg.Executor.make()
  return withPostgresLock(() => runPostgres(exercise("postgres", ({ plan }) => ({
    direct: db.execute(plan), prepared: db.prepare(plan).execute
  }))))
})

test("MySQL applies supported writes in direct and prepared execution", () => {
  const db = My.Executor.make()
  return runMysql(exercise("mysql", ({ plan }) => ({
    direct: db.execute(plan), prepared: db.prepare(plan).execute
  })))
})

test("SQLite applies supported writes in direct and prepared execution", () => {
  const db = Sq.Executor.make()
  const run = exercise("sqlite", ({ plan }) => ({
    direct: db.execute(plan), prepared: db.prepare(plan).execute
  }))
  return Effect.runPromise(run.pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
})
