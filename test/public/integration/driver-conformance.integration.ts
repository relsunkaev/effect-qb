import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { driverConformance } from "effect-qb/testing"
import { runMysql, runPostgres } from "./helpers.ts"

const checks = ["roundTrip", "prepared", "stream", "interrupt", "uniqueViolation", "rollback", "drop"] as const

test("PostgreSQL driver contract", async () => {
  expect(await runPostgres(driverConformance(Pg.Executor.make(), {
    affectedRows: true, transaction: Pg.Executor.withNormalizedTransaction
  }))).toEqual(["create", "insert", "affectedRows", ...checks])
})

test("MySQL driver contract", async () => {
  expect(await runMysql(driverConformance(My.Executor.make(), {
    affectedRows: true, transaction: My.Executor.withNormalizedTransaction
  }))).toEqual(["create", "insert", "affectedRows", ...checks])
})

test("Bun SQLite driver contract", async () => {
  const suite = driverConformance(Sq.Executor.make(), { transaction: Sq.Executor.withNormalizedTransaction })
  expect(await Effect.runPromise(suite.pipe(Effect.provideService(SqlClient.SafeIntegers, true), Effect.provide(SqliteClient.layer({
    filename: ":memory:", disableWAL: true
  }))))).toEqual(["create", "insert", ...checks])
})
