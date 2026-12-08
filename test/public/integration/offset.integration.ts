import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Mysql from "#mysql"
import * as Postgres from "#postgres"
import * as Sqlite from "#sqlite"
import { Query } from "#standard"
import { runMysql, runPostgres } from "./helpers.ts"

const rows = Query.values([{ id: 1 }, { id: 2 }, { id: 3 }]).pipe(Query.as("offset_rows"))
const plan = Query.select({ id: rows.id }).pipe(Query.from(rows), Query.orderBy(rows.id), Query.offset(1))
const expected = [{ id: 2 }, { id: 3 }]

test("postgres skips rows with an offset and no explicit limit", async () => {
  expect(await runPostgres(Postgres.Executor.make().execute(plan))).toEqual(expected)
})

test("mysql skips rows with an offset and no explicit limit", async () => {
  expect(await runMysql(Mysql.Executor.make().execute(plan))).toEqual(expected)
})

test("sqlite skips rows with an offset and no explicit limit", async () => {
  const result = await Effect.runPromise(Sqlite.Executor.make().execute(plan).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(result).toEqual(expected)
})
