import { test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { exercise } from "../conformance/live.js"
import { lookup } from "../conformance/scenarios.js"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL decodes the supported query scenarios", () => {
  const executor = Pg.Executor.make()
  const run = exercise("postgres", ({ plan }) => ({
    direct: executor.execute(plan),
    prepared: executor.prepare(plan).execute
  }), executor.prepare(lookup).execute)
  return withPostgresLock(() => runPostgres(run))
})

test("MySQL decodes the supported query scenarios", () => {
  const executor = My.Executor.make()
  return runMysql(exercise("mysql", ({ plan }) => ({
    direct: executor.execute(plan),
    prepared: executor.prepare(plan).execute
  }), executor.prepare(lookup).execute))
})

test("SQLite decodes the supported query scenarios", () => {
  const executor = Sq.Executor.make()
  const run = exercise("sqlite", ({ plan }) => ({
    direct: executor.execute(plan),
    prepared: executor.prepare(plan).execute
  }), executor.prepare(lookup).execute)
  return Effect.runPromise(run.pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
})
