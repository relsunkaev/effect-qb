import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Pg from "#postgres"
import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { filterSchemaModel } from "../../../packages/database/src/internal/postgres-source-filter.js"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("filtering the live catalog keeps types and sequences referenced only by expressions", async () => {
  await withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_catalog")
    yield* sql.unsafe(`create type qb_catalog."CaseState" as enum ('new', 'old')`)
    yield* sql.unsafe("create sequence qb_catalog.ids")
    yield* sql.unsafe(`create view qb_catalog.latest as
      select 'new'::qb_catalog."CaseState" as state, nextval('qb_catalog.ids') as id`)
    yield* sql.unsafe(`create table qb_catalog.entries (
      state text default ('new'::qb_catalog."CaseState")::text
    )`)
    yield* sql.unsafe('create table qb_catalog.audit (state qb_catalog."CaseState")')
    const schemas = ["qb_catalog"]
    const all = yield* introspectPostgresSchema({ schemas })
    expect(all.tables.find(t => t.name === "audit")?.columns[0]?.dbTypeKind).toBe("CaseState")
    for (const name of ["latest", "entries", "audit"]) {
      const filter = { schemas, tables: [name] }
      const filtered = yield* introspectPostgresSchema(filter)
      expect(filtered.enums.map(type => type.name)).toEqual(["CaseState"])
      expect(filtered.sequences?.map(sequence => sequence.name) ?? []).toEqual(name === "latest" ? ["ids"] : [])
      const offline = filterSchemaModel(all, filter)
      expect(filtered.enums).toEqual(offline.enums)
      expect(filtered.sequences ?? []).toEqual(offline.sequences ?? [])
    }
    yield* sql.unsafe("drop schema qb_catalog cascade")
  }))))
})
