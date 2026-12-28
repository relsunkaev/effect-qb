import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Pg from "#postgres"
import * as Catalog from "../../../packages/database/src/postgres/catalog.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { quote } from "../../../packages/database/src/internal/postgres-identifier.js"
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

test("a live catalog preserves empty schemas, installed extensions and validation status through offline planning", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const inspect = introspectPostgresSchema({ schemas: ["qb_catalog_checks", "qb_catalog_empty"] })
    yield* sql.unsafe("create schema qb_catalog_empty")
    yield* sql.unsafe("create schema qb_catalog_checks")
    yield* sql.unsafe("create extension if not exists pg_trgm with schema qb_catalog_checks")
    const extension = (yield* inspect).extensions?.find(item => item.name === "pg_trgm")!
    expect(extension.version).toBeTruthy()
    const similarity = quote(extension.schemaName) + ".similarity"
    yield* sql.unsafe("create domain qb_catalog_checks.label as text")
    yield* sql.unsafe(`alter domain qb_catalog_checks.label add constraint valid_label
      check (${similarity}(value, 'test') >= 0) not valid`)
    yield* sql.unsafe("create table qb_catalog_checks.parents (id integer primary key)")
    yield* sql.unsafe("create table qb_catalog_checks.orders (parent integer, label text)")
    yield* sql.unsafe(`alter table qb_catalog_checks.orders add constraint valid_ref
      foreign key (parent) references qb_catalog_checks.parents(id) not valid`)
    yield* sql.unsafe(`alter table qb_catalog_checks.orders add constraint valid_order
      check (${similarity}(label, 'test') >= 0) not valid`)
    yield* sql.unsafe(`create view qb_catalog_checks.scores as
      select ${similarity}(label, 'test') as score from qb_catalog_checks.orders`)
    const json = Catalog.encode(Catalog.fromModel(yield* inspect))
    const observed = Catalog.toModel(yield* Catalog.decodeEffect(json))
    expect(observed.schemas).toContain("qb_catalog_empty")
    const edges = Catalog.dependencies(observed).filter(edge => edge.kind === "extension" && edge.requires.name === "pg_trgm")
    expect(edges.map(edge => edge.object.name).sort()).toEqual(["label", "orders", "scores"])
    const desired = {
      ...observed,
      tables: observed.tables.map(table => ({
        ...table, options: table.options.map(option =>
          option.kind === "foreignKey" || option.kind === "check" ? { ...option, validated: true } : option)
      })),
      domains: observed.domains!.map(domain => ({
        ...domain, managed: true, checks: domain.checks.map(check => ({ ...check, validated: true }))
      }))
    }
    const plan = planPostgresSchemaDiff(desired, observed)
    expect(plan.changes.map(change => change.kind)).toEqual(Array(3).fill("validateConstraint"))
    for (const change of plan.executableChanges) yield* sql.unsafe(change.sql)
    expect(planPostgresSchemaDiff(desired, yield* inspect).changes).toEqual([])
    yield* sql.unsafe("drop schema qb_catalog_checks cascade")
    yield* sql.unsafe("drop schema qb_catalog_empty")
  })))))
