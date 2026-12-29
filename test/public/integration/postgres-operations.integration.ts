import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Catalog from "effect-db/postgres/catalog"
import { Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import type { ColumnModel, SchemaModel, TableModel, TableOptionSpec } from "effect-qb/postgres/metadata"

import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { renderMigrationFile } from "../../../packages/database/src/postgres/migrate.js"
import { planPostgresSchemaDiff as diff, selectedPostgresSchemaChanges } from "../../../packages/database/src/postgres/push.js"
import { execPostgres, runPostgres } from "./helpers.js"

const column = (name: string, nullable = false): ColumnModel => ({
  name, ddlType: "integer", dbTypeKind: "int4", nullable, hasDefault: false, generated: false
})
const empty: SchemaModel = { dialect: "postgres", tables: [], enums: [] }
const inspect = (schema: string) => runPostgres(introspectPostgresSchema({ schemas: [schema] }))
const namespace = () => "effectdb_ops_" + crypto.randomUUID().replaceAll("-", "")

test("postgres applies and reverses ALTER COLUMN without erasing rows or recreating a table", async () => {
  const schema = namespace()
  const table = `"${schema}".entries`
  try {
    await execPostgres(`create schema "${schema}";
      create table ${table} (id int primary key, count int not null default 7, label varchar(10));
      insert into ${table} (id, count, label) values (1, 42, 'preserved')`)
    const before = await inspect(schema)
    const source: SchemaModel = {
      ...before,
      tables: before.tables.map(t => ({
        ...t,
        columns: t.columns.map(c => c.name === "count" ? { ...c, nullable: true, defaultSql: "15" }
          : c.name === "label" ? { ...c, ddlType: "varchar(40)" } : c)
      }))
    }
    const plan = diff(source, before)
    expect(plan.safeChanges.map(c => c.kind).sort()).toEqual(["alterColumnType", "dropNotNull", "setDefault"])
    const [up, down] = renderMigrationFile(plan.safeChanges).split("-- effect-db:down")
    expect(down).toBeDefined()
    await execPostgres(up!)
    expect(diff(source, await inspect(schema)).changes).toEqual([])
    await execPostgres(`insert into ${table} (id) values (2)`)
    expect(await execPostgres(`select * from ${table} order by id`)).toEqual([
      { id: 1, count: 42, label: "preserved" },
      { id: 2, count: 15, label: null }
    ])
    await execPostgres(down!)
    expect(diff(before, await inspect(schema)).changes).toEqual([])
    await execPostgres(`insert into ${table} (id) values (3)`)
    expect(await execPostgres(`select count from ${table} order by id`))
      .toEqual([{ count: 42 }, { count: 15 }, { count: 7 }])
  } finally {
    await execPostgres(`drop schema if exists "${schema}" cascade`)
  }
}, 30000)

test("postgres preserves decimal scale and collated enum dependencies during in-place alterations", async () => {
  const schema = namespace()
  const table = `"${schema}".entries`
  try {
    await execPostgres(`create schema "${schema}";
      create type "${schema}"."State" as enum ('draft');
      create table ${table} (
        amount numeric(10) not null,
        places integer default scale(1.0),
        state text default ('draft'::"${schema}"."State"::text collate "C")
      );
      insert into ${table} (amount) values (42)`)
    const before = await inspect(schema)
    expect(diff({ ...before, enums: [] }, before).manualChanges.map(c => c.kind)).toEqual(["dropEnum"])

    const desired: SchemaModel = {
      ...before,
      tables: before.tables.map(t => ({
        ...t,
        columns: t.columns.map(c => c.name === "places" ? { ...c, defaultSql: "scale(1.00)" }
          : c.name === "amount" ? { ...c, ddlType: "decimal(10)", nullable: true } : c)
      }))
    }
    const plan = diff(desired, before)
    expect(plan.safeChanges.map(c => c.kind).sort()).toEqual(["dropNotNull", "setDefault"])
    const [up, down] = renderMigrationFile(plan.safeChanges).split("-- effect-db:down")
    await execPostgres(up!)
    expect(diff(desired, await inspect(schema)).changes).toEqual([])
    await execPostgres(`insert into ${table} (amount) values (43)`)
    expect(await execPostgres(`select places, state from ${table} order by amount`))
      .toEqual([{ places: 1, state: "draft" }, { places: 2, state: "draft" }])
    await execPostgres(down!)
    expect(diff(before, await inspect(schema)).changes).toEqual([])

    await execPostgres(`alter table ${table} add column states "${schema}"."State"[];
      update ${table} set states = '{draft}' where amount = 42`)
    const stored = await inspect(schema)
    expect(stored.tables[0]?.columns.find(c => c.name === "states")?.dbTypeKind).toBe("State[]")
    const state = Pg.enum("State", ["draft"], schema)
    const renamed = Pg.Metadata.toTableModel(Pg.Schema.make(schema).table("entries", {
      history: state.column().pipe(Pg.Column.array(), Column.nullable)
    })).columns[0]!
    const rename = diff({
      ...stored,
      tables: stored.tables.map(t => ({ ...t, columns: t.columns.map(c => c.name === "states" ? renamed : c) }))
    }, stored)
    expect(rename.changes.map(c => c.kind)).toEqual(["renameColumn"])
    await execPostgres(rename.safeChanges[0]!.sql)
    expect(await execPostgres(`select history[1]::text as first_state from ${table} order by amount`))
      .toEqual([{ first_state: "draft" }, { first_state: null }])
  } finally {
    await execPostgres(`drop schema if exists "${schema}" cascade`)
  }
}, 30000)

test("visible varchar overloads keep explicit text casts significant, including offline", async () => {
  const schema = namespace()
  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(`create schema "${schema}"`)
    yield* sql.unsafe(`set local search_path = "${schema}", public`)
    yield* sql.unsafe(`create function lower() returns text immutable language sql as $$ select 'other'::text $$`)
    yield* sql.unsafe(`create function lower(integer) returns text immutable language sql as $$ select 'other'::text $$`)
    yield* sql.unsafe(`create table items (
      label varchar(40), folded text generated always as (lower(label::text)) stored
    )`)
    const ordinary = yield* introspectPostgresSchema({ schemas: [schema] })
    expect(ordinary.textFunctionOverloads ?? []).not.toContain("lower")
    yield* sql.unsafe(`create function lower(varchar) returns text immutable language sql as $$ select 'custom'::text $$`)
    expect(yield* sql.unsafe(`insert into items (label) values ('ABC') returning folded, lower(label) as other`))
      .toEqual([{ folded: "abc", other: "custom" }])
    const stored = yield* introspectPostgresSchema({ schemas: [schema] })
    const desired = {
      dialect: "postgres" as const, enums: [], tables: stored.tables.map(t => ({
        ...t, columns: t.columns.map(c => c.generated ? { ...c, generatedSql: "lower(label)" } : c)
      }))
    }
    const offline = Catalog.toModel(Catalog.decode(Catalog.encode(Catalog.fromModel(stored))))
    expect(diff(desired, ordinary).changes).toEqual([])
    for (const observed of [stored, offline]) {
      expect(diff(desired, observed).manualChanges.map(c => c.member)).toEqual(["folded"])
    }
    yield* sql.unsafe(`drop schema "${schema}" cascade`)
  })))
})

test("postgres widens a generated column's input only after its dependent is explicitly removed", async () => {
  const schema = namespace()
  const table = `"${schema}".entries`
  try {
    await execPostgres(`create schema "${schema}";
      create table ${table} ("a""b" varchar(10), extra varchar(10),
        derived text generated always as (lower("a""b")) stored);
      insert into ${table} ("a""b", extra) values ('Original', 'kept')`)
    const before = await inspect(schema)
    const desired = (keepDerived: boolean): SchemaModel => ({
      ...before,
      tables: before.tables.map(t => ({
        ...t,
        columns: t.columns.filter(c => keepDerived || !c.generated)
          .map(c => c.generated ? c : { ...c, ddlType: "varchar(40)" })
      }))
    })
    const partial = diff(desired(true), before)
    expect(partial.manualChanges.map(c => c.member)).toEqual(['a"b'])
    expect(partial.safeChanges.map(c => c.member)).toEqual(["extra"])
    await execPostgres(partial.safeChanges[0]!.sql)
    expect(await execPostgres(`select * from ${table}`)).toEqual([{ 'a"b': "Original", extra: "kept", derived: "original" }])

    const plan = diff(desired(false), await inspect(schema))
    expect(plan.safeChanges).toEqual([])
    expect(plan.executableChanges.map(c => c.kind)).toEqual(["dropColumn", "alterColumnType"])
    await execPostgres(renderMigrationFile(plan.executableChanges))
    expect(diff(desired(false), await inspect(schema)).changes).toEqual([])
    expect(await execPostgres(`select * from ${table}`)).toEqual([{ 'a"b': "Original", extra: "kept" }])
  } finally {
    await execPostgres(`drop schema if exists "${schema}" cascade`)
  }
}, 30000)

test("postgres orders cyclic and self references, a referenced unique index and their inverse operations", async () => {
  const schemaName = namespace()
  const primary = { kind: "primaryKey", columns: ["id"] } as const
  const index = { kind: "index", unique: true, columns: ["id"] } as const
  const reference = (tableName: string): TableOptionSpec => ({
    kind: "foreignKey", columns: ["ref"],
    references: () => ({ schemaName, tableName, columns: ["id"] })
  })
  const table = (name: string, ...options: TableOptionSpec[]): TableModel => ({
    kind: "table", name, schemaName, columns: [column("id"), column("ref", true)], options
  })
  const schema: SchemaModel = {
    ...empty,
    tables: [
      table("a_child", reference("z_parent")),
      table("first", primary, reference("second")),
      table("second", primary, reference("first")),
      table("self", primary, reference("self")),
      table("self_index", index, reference("self_index")),
      table("z_parent", index)
    ]
  }
  try {
    const plan = diff(schema, empty)
    expect(plan.unsafeChanges).toEqual([])
    const [up, down] = renderMigrationFile(plan.safeChanges).split("-- effect-db:down")
    expect(down).toBeDefined()
    await execPostgres(up!)
    expect(diff(schema, await inspect(schemaName)).changes).toEqual([])
    await execPostgres(`create table "${schemaName}".unrelated (id int)`)
    await execPostgres(down!)
    expect((await inspect(schemaName)).tables.map(t => t.name)).toEqual(["unrelated"])
    await execPostgres(`drop table "${schemaName}".unrelated`)
    await execPostgres(up!)
    const removals = diff(empty, await inspect(schemaName))
    expect(selectedPostgresSchemaChanges(removals, false)).toEqual([])
    expect(removals.manualChanges).toEqual([])
    await execPostgres(renderMigrationFile(selectedPostgresSchemaChanges(removals, true)))
    expect((await inspect(schemaName)).tables).toEqual([])
  } finally {
    await execPostgres(`drop schema if exists "${schemaName}" cascade`)
  }
}, 30000)

test("postgres default literals from table definitions stay in sync after creation and alteration", async () => {
  const schema = namespace()
  const db = Pg.Schema.make(schema)
  const model = (value: string) => Pg.Metadata.fromDiscoveredValues([
    db.table("defaults", {
      label: Column.text().pipe(Column.default(Query.literal(value))),
      short: Column.text().pipe(Pg.Column.ddlType("character varying(40)"), Column.default(Query.literal(value)))
    })
  ])
  try {
    const before = model("one  two")
    await execPostgres(renderMigrationFile(diff(before, empty).safeChanges).split("-- effect-db:down")[0]!)
    const current = await inspect(schema)
    expect(diff(before, current).changes).toEqual([])
    const next = model("one two")
    const plan = diff(next, current)
    expect(plan.safeChanges.map(c => c.kind)).toEqual(["setDefault", "setDefault"])
    const [up, down] = renderMigrationFile(plan.safeChanges).split("-- effect-db:down")
    await execPostgres(up!)
    expect(diff(next, await inspect(schema)).changes).toEqual([])
    expect(await execPostgres(`insert into "${schema}".defaults default values returning *`))
      .toEqual([{ label: "one two", short: "one two" }])
    await execPostgres(down!)
    expect(diff(before, await inspect(schema)).changes).toEqual([])
  } finally {
    await execPostgres(`drop schema if exists "${schema}" cascade`)
  }
}, 30000)

test("postgres moves a primary key to an identity column used by a generated expression", async () => {
  const schemaName = namespace()
  const table = `"${schemaName}".entries`
  try {
    await execPostgres(`create schema "${schemaName}";
      create table ${table} (id int constraint original primary key);
      insert into ${table} (id) values (7)`)
    const before = await inspect(schemaName)
    const desired: SchemaModel = {
      ...before,
      tables: before.tables.map(t => ({
        ...t,
        options: [{ kind: "primaryKey", name: "replacement", columns: ["z"] }],
        columns: [
          ...t.columns,
          { ...column("z"), generated: true, identity: { generation: "always" } },
          { ...column("a"), generated: true, generatedSql: "z * 2" }
        ]
      }))
    }
    const plan = diff(desired, before)
    expect(plan.safeChanges.map(c => c.kind)).toEqual(["addColumn", "addColumn"])
    const [up, down] = renderMigrationFile(plan.executableChanges).split("-- effect-db:down")
    expect(down).toBeDefined()
    await execPostgres(up!)
    expect(diff(desired, await inspect(schemaName)).changes).toEqual([])
    expect(await execPostgres(`select id, z, a from ${table}`)).toEqual([{ id: 7, z: 1, a: 2 }])
    await execPostgres(down!)
    expect(diff(before, await inspect(schemaName)).changes).toEqual([])
    expect(await execPostgres(`select id from ${table}`)).toEqual([{ id: 7 }])
  } finally {
    await execPostgres(`drop schema if exists "${schemaName}" cascade`)
  }
}, 30000)
