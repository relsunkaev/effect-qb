import { test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

import { exercise } from "../conformance/live-ddl.js"

test("PostgreSQL DDL and transaction characteristics", () => {
  const executor = Pg.Executor.make()
  const run = exercise("postgres", ({ plan }) => ({
    direct: executor.execute(plan), prepared: executor.prepare(plan).execute,
    metadata: Effect.map(executor.executeResult(plan), (result) => result.rows)
  }))
  return withPostgresLock(() => runPostgres(run))
})

test("MySQL DDL and transaction characteristics", () => {
  const executor = My.Executor.make()
  return runMysql(exercise("mysql", ({ plan }) => ({
    direct: executor.execute(plan), prepared: executor.prepare(plan).execute,
    metadata: Effect.map(executor.executeResult(plan), (result) => result.rows)
  })))
})

test("SQLite DDL", () => {
  const executor = Sq.Executor.make()
  const run = exercise("sqlite", ({ plan }) => ({
    direct: executor.execute(plan), prepared: executor.prepare(plan).execute,
    metadata: Effect.map(executor.executeResult(plan), (result) => result.rows)
  }))
  return Effect.runPromise(run.pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
})
