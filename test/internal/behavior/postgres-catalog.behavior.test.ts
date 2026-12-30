import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join, relative } from "node:path"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Graph from "effect/Graph"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import { Column, Query, Table } from "#standard"
import * as Pg from "#postgres"
import { fromDiscoveredValues, toTableModel, normalizeSequenceOptions, type TableModel } from "effect-qb/postgres/metadata"
import * as Catalog from "../../../packages/database/src/postgres/catalog.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { filterSchemaModel } from "../../../packages/database/src/internal/postgres-source-filter.js"
import { discoverSourceSchema } from "../../../packages/database/src/internal/postgres-source-discovery.js"
import { planPostgresPullEffect, planPostgresPull } from "../../../packages/database/src/postgres/pull.js"

const empty = { dialect: "postgres", tables: [], enums: [] } as const

const fixture = (): Catalog.CatalogModel => {
  const parents = Table.make("parents", { id: Column.int().pipe(Column.primaryKey) })
  const children = Table.make("children", {
    id: Column.int().pipe(Column.primaryKey),
    parent: Column.int().pipe(Column.references(() => parents.id)),
    label: Column.text()
  })
  const child = toTableModel(children)
  return {
    dialect: "postgres",
    schemas: ["empty"],
    enums: [{ kind: "enum", name: "state", values: ["new", "done"] }],
    domains: [
      { kind: "domain", name: "positive", managed: true, baseType: "integer", nullable: false, checks: [{ name: "gt0", sql: "value > 0" }] },
      { kind: "domain", name: "active", managed: true, baseType: '"public"."state"', nullable: true, checks: [] }
    ],
    tables: [toTableModel(parents), {
      ...child,
      columns: [
        ...child.columns,
        { name: "state", dbTypeKind: "active", typeKind: "d", typeSchema: "public", ddlType: '"public"."active"',
          nullable: true, hasDefault: false, generated: false },
        { name: "number", dbTypeKind: "positive", typeKind: "d", typeSchema: "public", ddlType: '"public"."positive"',
          nullable: false, hasDefault: true, generated: false, defaultSql: "nextval('ids'::regclass)" }
      ],
      options: [...child.options,
        { kind: "check", name: "not_empty", predicate: Pg.SchemaExpression.fromSql("length(label) > 0") },
        { kind: "index", name: "by_label", keys: [
          { kind: "expression", expression: Pg.SchemaExpression.fromSql("lower(label)"), order: "desc" }
        ], include: ["id"], predicate: Pg.SchemaExpression.fromSql("parent > 0") }
      ]
    }],
    sequences: [{ kind: "sequence", name: "ids", ...normalizeSequenceOptions({ managed: true }) }],
    views: [{
      kind: "view", name: "labels", sql: "select label from children", materialized: false,
      dependencies: [{ name: "children" }]
    }]
  }
}

test("schema snapshots serialize live metadata and rebuild an equivalent migration plan offline", async () => {
  const original = fixture()
  const json = Catalog.encode(Catalog.fromModel(original))
  expect(Catalog.encode(Catalog.fromModel({ ...original, tables: [...original.tables].reverse() }))).toBe(json)
  const snapshot = await Effect.runPromise(Catalog.decodeEffect(json))
  expect(snapshot.schemas).toEqual(["empty", "public"])
  const child = snapshot.tables[0]!
  expect(child.options.find((item) => item.kind === "foreignKey")?.references).toEqual({
    schemaName: "public", tableName: "parents", columns: ["id"]
  })
  expect(child).not.toHaveProperty("table")
  expect(child.columns[0]).not.toHaveProperty("column")
  const restored = Catalog.toModel(snapshot)
  expect(Catalog.encode(Catalog.fromModel(restored))).toEqual(json)
  expect(planPostgresSchemaDiff(original, restored).changes).toEqual([])
  expect(planPostgresSchemaDiff(restored, original).changes).toEqual([])
  const changes = planPostgresSchemaDiff(restored, empty).changes
  const planned = changes.map((item) => item.kind)
  expect(planned.indexOf("createEnum")).toBeLessThan(changes.findIndex((item) => item.object.name === "active"))
  expect(planned.indexOf("createTable")).toBeLessThan(planned.indexOf("createView"))
  expect(planned).toContain("createIndex")
})

test("filtered catalogs retain required types and sequences and distinguish unmanaged external references", () => {
  const full = fixture()
  expect(filterSchemaModel(full, { schemas: ["empty"] }).schemas).toEqual(["empty"])
  const filtered = filterSchemaModel(full, { tables: ["children"] })
  expect(filtered.enums.map((item) => item.name)).toEqual(["state"])
  expect(filtered.sequences?.map((item) => item.name)).toEqual(["ids"])
  expect(filtered.domains?.map((item) => item.name)).toEqual(["positive", "active"])
  expect(filtered.views).toEqual([])
  const graph = Catalog.graph(Catalog.toModel(Catalog.fromModel(filtered)))
  const objects = Array.from(Graph.values(Graph.nodes(graph)))
  expect(objects).toContainEqual({ kind: "external", schema: "public", name: "parents", externalKind: "relation" })
  expect(objects).toContainEqual({ kind: "index", schema: "public", name: "by_label", table: "children" })
  expect(objects).toContainEqual({ kind: "constraint", schema: "public", name: "not_empty", table: "children" })
  expect(objects.some((item) => item.kind === "table" && item.name === "parents")).toBe(false)
})

test("identity modes and generated columns survive strict snapshot validation", async () => {
  const model = fromDiscoveredValues([Table.make("items", {
    id: Column.int().pipe(Pg.Column.identityAlways),
    position: Column.int().pipe(Pg.Column.identityByDefault),
    marker: Column.int().pipe(Column.generated(Query.literal(1)))
  })])
  const json = Catalog.encode(Catalog.fromModel(model))
  const restored = Catalog.toModel(await Effect.runPromise(Catalog.decodeEffect(json)))
  expect(planPostgresSchemaDiff(model, restored).changes).toEqual([])
  expect(restored.tables[0]?.columns.map((field) => field.identity?.generation ?? field.generatedSql))
    .toEqual(["always", "byDefault", "1"])
})

test("view dependencies include explicit casts and regclass references without duplicate relation edges", () => {
  const source = fixture()
  const view = {
    ...source.views![0]!,
    sql: "select 'new'::state, nextval('ids'::regclass), label from children",
    dependencies: [{ name: "children" }, { name: "ids" }]
  }
  const model = { ...source, views: [view] }
  const edges = Catalog.dependencies(model).filter((edge) => edge.object.kind === "view")
  expect(edges.map((edge) => edge.requires.kind).sort()).toEqual(["enum", "schema", "sequence", "table"])
  const subset = filterSchemaModel(model, { tables: ["labels"] })
  expect(subset.sequences?.map((item) => item.name)).toEqual(["ids"])
  expect(subset.enums.map((item) => item.name)).toEqual(["state"])
  expect(subset.tables).toEqual([])
})

test("cyclic keys use qualified identities, including quoted periods, and leave self keys inline", () => {
  const table = (schemaName: string, name: string): TableModel => ({
    ...toTableModel(Table.make(name, { id: Column.int() })), schemaName
  })
  const left = table("a.b", "c")
  const right = table("a", "b.c")
  const fk = (target: TableModel) => ({
    kind: "foreignKey", columns: ["id"],
    references: () => ({ schemaName: target.schemaName, tableName: target.name, columns: ["id"] as const })
  } as const)
  const forward = fk(right)
  const backward = fk(left)
  const self = { ...fk(left), name: "self_id" }
  const nodes = [{ ...left, options: [forward, self] }, { ...right, options: [backward] }]
  expect(Catalog.cyclicForeignKeys(nodes)).toEqual(new Set([forward, backward]))
  const snapshot = Catalog.fromModel({ ...empty, tables: nodes })
  expect(snapshot.tables.length).toBe(2)
  expect(Catalog.dependencies(Catalog.toModel(snapshot)).filter((edge) => edge.kind === "foreignKey")).toHaveLength(3)
})

test("malformed snapshots fail at the boundary before planning", async () => {
  const snapshot = Catalog.fromModel(fixture())
  const table = snapshot.tables[0]!
  for (const changed of [
    { version: 2 }, { dialect: "sqlite" }, { typo: true }, { schemas: [] },
    { tables: [table, table] },
    { tables: [{ ...table, options: [{ kind: "index" }] }] },
    { tables: [{ ...table, options: [{ kind: "primaryKey", columns: ["missing"] }] }] },
    { tables: [{ ...table, options: [{ kind: "foreignKey", columns: ["parent"], references: {
      schemaName: "public", tableName: "parents", columns: ["missing"]
    } }] }, snapshot.tables[1]] }
  ]) {
    expect(() => Catalog.decode(JSON.stringify({ ...snapshot, ...changed }))).toThrow()
  }
  const index = { kind: "index", columns: ["id"], name: "by_id" }
  const primary = { kind: "primaryKey", columns: ["id"] }
  for (const options of [
    [index, index], [{ ...index, name: table.name }], [{ ...index, method: "btree; select 1" }],
    [primary, { ...primary, name: "second" }],
    [{ ...primary, columns: ["id", "id"] }],
    [{ ...primary, initiallyDeferred: true, deferrable: false }],
    [primary, { kind: "check", name: "children_pkey", predicate: "true" }]
  ]) {
    expect(() => Catalog.decode(JSON.stringify({ ...snapshot, tables: [{ ...table, options }] }))).toThrow()
  }
  for (const invalid of [
    { generated: true }, { hasDefault: true }, { defaultSql: "1" },
    { identity: { generation: "always" }, generated: true, generatedSql: "1" }
  ]) {
    const columns = [{ ...table.columns[0], ...invalid }, ...table.columns.slice(1)]
    expect(() => Catalog.decode(JSON.stringify({ ...snapshot, tables: [{ ...table, columns }] }))).toThrow()
  }
  for (const sql of ["select $1", "select 1; select 2", "select * from children for update", "select 1 into another"]) {
    const json = JSON.stringify({ ...snapshot, views: [{ ...snapshot.views[0], sql }] })
    await expect(Effect.runPromise(Catalog.decodeEffect(json))).rejects.toThrow()
  }
  const domains = [{ ...snapshot.domains[0], baseType: "integer || 'x'" }]
  await expect(Effect.runPromise(Catalog.decodeEffect(JSON.stringify({ ...snapshot, domains })))).rejects.toThrow()
  const subquery = [{ ...snapshot.domains[0], defaultSql: "(select 1)" }]
  await expect(Effect.runPromise(Catalog.decodeEffect(JSON.stringify({ ...snapshot, domains: subquery })))).rejects.toThrow()
})

const pull = (model: Catalog.CatalogModel, tables?: string[]) => Effect.runPromise(
  planPostgresPullEffect("/workspace", { include: ["src/**/*.ts"] }, {
    declarations: [], bindings: [], model: empty
  }, model, tables ? { tables } : undefined).pipe(
    Effect.provide(FileSystem.layerNoop({ readFileString: () => Effect.succeed("") })),
    Effect.provide(Path.layer)
  )
)

test("pull warns when declarations would require validating staged constraints", async () => {
  const model = fixture()
  const plan = await pull({
    ...model,
    domains: model.domains!.map(domain => ({
      ...domain, checks: domain.checks.map(check => ({ ...check, validated: false }))
    })),
    tables: model.tables.map(table => ({
      ...table, options: table.options.map(option => option.kind === "foreignKey" ? { ...option, validated: false } : option)
    }))
  })
  expect(plan.warnings?.filter(note => note.includes("NOT VALID"))).toHaveLength(2)
})

test("pull produces executable domain, sequence and opted-in view declarations", async () => {
  const original = fixture()
  const model: Catalog.CatalogModel = {
    ...original,
    domains: [
      { kind: "domain", name: "child", managed: true, baseType: "public.positive", nullable: true, checks: [] },
      ...original.domains!
    ]
  }
  const automatic = await pull(model)
  expect(automatic.updates[0]!.after).not.toContain("View.fromSql")
  const selected = await pull(model, ["labels", "children", "parents"])
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-"))
  try {
    const file = join(directory, "schema.ts")
    await Bun.write(file, selected.updates[0]!.after)
    const module = await import(file)
    const discovered = fromDiscoveredValues(Object.values(module))
    expect(discovered.domains?.map((domain) => domain.name).sort()).toEqual(["active", "child", "positive"])
    expect(discovered.sequences?.find((sequence) => sequence.name === "ids")?.managed).toBe(true)
    expect(discovered.tables.find((table) => table.name === "children")?.columns.find((column) => column.name === "state")?.typeKind).toBe("d")
    expect(discovered.views?.[0]?.name).toBe("labels")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("pull shares collision-free imports across tables, domains, sequences, enums and views", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-imports-"))
  try {
    const file = join(directory, "public.schema.ts")
    const source = { include: [relative(process.cwd(), file)] }
    await Bun.write(file, `
import type { Column } from "effect-qb"
import * as Pg from "effect-qb/postgres/trigram"
export const search = Pg.similarity
export const StdRoot = "user namespace"
export const Index = 1
export interface Check { name: string }
`)
    const database = fixture()
    const plan = async () => planPostgresPull(process.cwd(), source, await discoverSourceSchema(process.cwd(), source), database, { tables: ["labels"] })
    const updated = (await plan()).updates[0]!.after
    for (const reference of ["Pg_2.enum(", "Pg_2.domain(", "Pg_2.SchemaExpression.fromSql(", "Pg_2.sequence(",
      "Pg_2.View.fromSql(", "Column_2.int()", "StdRoot_2.Query.", "Index_2.make(", "Check_2.make("]) {
      expect(updated).toContain(reference)
    }
    await Bun.write(file, updated)
    expect((await plan()).updates).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("pull leaves source view codecs, aliases and surrounding application code intact", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-source-"))
  try {
    const file = join(directory, "schema.ts")
    const original = `
import * as Database from "effect-qb/postgres"
import { Column, Query } from "effect-qb"
export const existing = Database.Schema.make("tenant").table("logs", { id: Column.int() })
const report = Database.View.fromSql({ schemaName: "tenant", name: "report", materialized: false, sql: "select 1", dependencies: [] })
export { report }
export const extra = Query.literal("preserved")
`
    await Bun.write(file, original)
    const source = { include: [relative(process.cwd(), file)] }
    const before = await discoverSourceSchema(process.cwd(), source)
    expect(before.model.tables).toHaveLength(1)
    const database = {
      ...before.model,
      domains: [{ ...fixture().domains![0]!, schemaName: "tenant" }],
      views: [{ ...before.model.views![0]!, sql: "select 2" }]
    }
    const plan = await planPostgresPull(process.cwd(), source, before, database)
    expect(plan.warnings?.[0]).toContain("preserving the source")
    const result = join(directory, "updated.ts")
    await Bun.write(result, plan.updates[0]!.after)
    const module = await import(result)
    expect(module.extra).toBeDefined()
    const model = fromDiscoveredValues(Object.values(module))
    expect(model.domains?.[0]?.schemaName).toBe("tenant")
    expect(model.tables[0]?.schemaName).toBe("tenant")
    expect(model.views?.[0]?.sql).toBe("select 1")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("pull merges terminal exports and remains stable with partial and aliased imports", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-exports-"))
  try {
    const file = join(directory, "schema.ts")
    const source = { include: [relative(process.cwd(), file)] }
    await Bun.write(file, `
import { Column as C } from "effect-qb"
import { Table, Query as Q } from "effect-qb"
const logs = Table.make("logs", { id: C.int() })
const marker = Q.literal("kept")
export { logs, marker as value, } // application API
`)
    const original = await discoverSourceSchema(process.cwd(), source)
    const database = {
      ...original.model,
      tables: [...original.model.tables, toTableModel(Table.make("items", { id: Column.int() }))]
    }
    const plan = await planPostgresPull(process.cwd(), source, original, database)
    const updated = plan.updates[0]!.after
    expect(updated).toContain("export { logs, marker as value, items, } // application API")
    await Bun.write(file, updated)
    const generated = await discoverSourceSchema(process.cwd(), source)
    expect(generated.model.tables.map((t) => t.name)).toEqual(["logs", "items"])
    const again = await planPostgresPull(process.cwd(), source, generated, database)
    expect(again.updates).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("pull uses only initialized prerequisites and reserves user bindings, even outside the filter", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-bindings-"))
  try {
    const file = join(directory, "schema.ts")
    const source = { include: [relative(process.cwd(), file)] }
    await Bun.write(file, `
import { Table, Column } from "effect-qb"
export const products = Table.make("products", { amount: Column.int() });const amount = 1
export default products
`)
    const amount = Pg.domain("amount", Column.int())
    const state = Pg.enum("state", ["ready", "paid"])
    const counter = Pg.sequence("default")
    const products = Table.make("products", {
      amount: amount.column(),
      state: state.column(),
      id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(counter)))
    })
    const model = fromDiscoveredValues([amount, state, counter, products])
    const discover = () => discoverSourceSchema(process.cwd(), source)
    const plan = await planPostgresPull(process.cwd(), source, await discover(), model)
    const updated = plan.updates[0]!.after
    expect(updated).toContain("const amount_2 = Pg.domain(")
    expect(updated).toContain("const _default = Pg.sequence(")
    await Bun.write(file, updated)
    const generated = await discover()
    expect(generated.model.tables[0]?.columns.map(c => c.typeKind)).toEqual(["d", "e", undefined])
    expect(generated.model.sequences?.[0]?.name).toBe("default")
    expect((await planPostgresPull(process.cwd(), source, generated, model)).updates).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("pull reuses the schema builder for inline enums and sequences", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-inline-"))
  try {
    const tenant = Pg.Schema.make("tenant")
    const model = fromDiscoveredValues([tenant.table("items", {
      id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(tenant.sequence("ids")))),
      state: tenant.enum("state", ["new", "done"]).column()
    })])
    const file = join(directory, "tenant.schema.ts")
    await Bun.write(file, (await pull(model)).updates[0]!.after)
    const source = { include: [relative(process.cwd(), file)] }
    const generated = await discoverSourceSchema(process.cwd(), source)
    expect((await planPostgresPull(process.cwd(), source, generated, model)).updates).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("successive pulls reuse cyclic foreign keys and preserve expressions that need raw SQL", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-cycle-"))
  try {
    const file = join(directory, "public.schema.ts")
    const source = { include: [relative(process.cwd(), directory) + "/*.ts"] }
    const model: Catalog.CatalogModel = {
      ...empty,
      tables: ["first", "second"].map((name, i) => ({
        kind: "table",
        name,
        columns: [
          { name: "id", ddlType: "int4", dbTypeKind: "int4", nullable: false, generated: false, hasDefault: false },
          { name: "price", ddlType: "numeric", dbTypeKind: "numeric", nullable: false, generated: false,
            hasDefault: true, defaultSql: "9007199254740993.12500" },
          { name: "tag", ddlType: "uuid", dbTypeKind: "uuid", nullable: false, generated: false,
            hasDefault: true, defaultSql: "gen_random_uuid()" }
        ],
        options: [
          { kind: "foreignKey", columns: ["id"], references: () => ({ tableName: i ? "first" : "second", columns: ["id"] }) },
          { kind: "check", name: "range", predicate: Pg.SchemaExpression.fromSql("id > 0 and id < 100 and id <> 50") },
          { kind: "check", name: "limit", predicate: Pg.SchemaExpression.fromSql("length(id::text) < 10") }
        ]
      }))
    }
    const discover = () => discoverSourceSchema(process.cwd(), source)
    const plan = await planPostgresPull(process.cwd(), source, await discover(), model)
    await Bun.write(file, plan.updates[0]!.after)
    const generated = await discover()
    for (const table of generated.model.tables) {
      expect(table.columns.map(field => field.defaultSql)).toEqual([undefined, "9007199254740993.12500", "gen_random_uuid()"])
      expect(table.options.filter(o => o.kind === "foreignKey")).toHaveLength(1)
      const constraints = Catalog.toTableSnapshot(table).options.filter(o => o.kind === "check")
      expect(constraints.find(c => c.name === "limit")?.predicate).toBe("length(id::text) < 10")
      expect(constraints.find(c => c.name === "range")?.predicate).toContain("50")
    }
    expect((await planPostgresPull(process.cwd(), source, generated, model)).updates).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("external extension requirements survive declaration discovery, filters and version 1 snapshots", async () => {
  const payload = Pg.Column.jsonb(Schema.Struct({ amount: Schema.Number })).pipe(Pg.Column.checkJsonSchema())
  const entries = Table.make("entries", { payload })
  const email = Pg.Type.define({ name: "citext", extension: "citext", schema: Schema.String })
  const users = Table.make("customers", { address: email.column() })
  const status = Pg.View.make("status", Query.select({
    ok: Pg.Jsonb.matchesSchema(entries.payload, { type: "object" })
  }).pipe(Query.from(entries)))
  const domain = Pg.Schema.make("public").domain("payload", payload)
  const source = fromDiscoveredValues([entries, users, status, domain, Table.make("independent", { id: Column.int() })])
  const declared = Catalog.fromModel(source)
  expect(declared.extensions).toBeUndefined()
  const restored = Catalog.toModel(await Effect.runPromise(Catalog.decodeEffect(Catalog.encode(declared))))
  const missing = planPostgresSchemaDiff(restored, { ...empty, extensions: [] })
  expect(missing.manualChanges.filter(c => c.object.kind === "extension").map(c => c.key).sort())
    .toEqual(["citext", "pg_jsonschema"])
  expect(missing.manualChanges.filter(c => c.object.kind !== "extension").map(c => c.object.name).sort())
    .toEqual(["customers", "entries", "payload", "status"])
  expect(missing.safeChanges.filter(c => c.kind === "createTable").map(c => c.object.name)).toEqual(["independent"])
  const extensions = ["citext", "pg_jsonschema"].map(name => ({
    kind: "extension" as const, name, schemaName: "tools", version: "2.3"
  }))
  const installed = { ...empty, extensions }
  expect(planPostgresSchemaDiff(restored, installed).manualChanges).toHaveLength(0)
  expect(planPostgresSchemaDiff(empty, installed).changes).toHaveLength(0)
  const filtered = filterSchemaModel({ ...restored, extensions }, { tables: ["entries"] })
  const catalog = Catalog.fromModel(filtered)
  const edges = Catalog.dependencies(Catalog.toModel(Catalog.decode(Catalog.encode(catalog))))
  expect(edges).toContainEqual({
    object: { kind: "table", schema: "public", name: "entries" },
    requires: { kind: "extension", schema: "tools", name: "pg_jsonschema" },
    kind: "extension"
  })
  expect(edges).toContainEqual({
    object: { kind: "extension", schema: "tools", name: "pg_jsonschema" },
    requires: { kind: "schema", schema: "tools", name: "tools" },
    kind: "schema"
  })
  expect(() => Catalog.fromModel({ ...installed, extensions: [...extensions, { ...extensions[0]!, schemaName: "other" }] }))
    .toThrow("Duplicate extension")
  expect(() => Catalog.decode(JSON.stringify({ ...catalog, extensions: [{ ...extensions[0], managed: true }] })))
    .toThrow()
  const moved = planPostgresSchemaDiff(installed, { ...empty, extensions: extensions.map(item => ({ ...item, schemaName: "other" })) })
  expect(moved.manualChanges).toHaveLength(2)
  expect(moved.executableChanges).toEqual([])
})

test("pull preserves exported declaration boundaries, Unicode and destructured bindings", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-spans-"))
  try {
    const file = join(directory, "schema.ts")
    const source = { include: [relative(process.cwd(), file)] }
    const declaration = 'export const logs = Table.make("logs", { id: Column.int() });'
    const original = [
      'import { Column, Table } from "effect-qb"',
      'const { label: items } = { label: "café 🐘" }',
      '/* keep 🐘 */ ' + declaration + ' // keep tail',
      'export { items as label, }'
    ].join("\r\n")
    await Bun.write(file, original)
    const before = await discoverSourceSchema(process.cwd(), source)
    const { start, end } = before.declarations[0]!
    expect(original.slice(start, end)).toBe(declaration)
    const database = fromDiscoveredValues([
      Table.make("logs", { id: Column.int(), note: Column.text() }),
      Table.make("items", { id: Column.int() })
    ])
    const plan = await planPostgresPull(process.cwd(), source, before, database)
    const updated = plan.updates[0]!.after
    expect(updated).toContain('/* keep 🐘 */ export const logs = Table.make("logs"')
    expect(updated).toContain("; // keep tail")
    expect(updated).toContain("export { items as label, items_2, }")
    await Bun.write(file, updated)
    expect((await import(file)).label).toBe("café 🐘")
    const after = await discoverSourceSchema(process.cwd(), source)
    expect((await planPostgresPull(process.cwd(), source, after, database)).updates).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("a truncated schema cannot produce an empty source snapshot", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-incomplete-"))
  try {
    const file = join(directory, "schema.ts")
    await Bun.write(file, 'import { Table } from "effect-qb"\nexport const logs = Table.make(')
    await expect(discoverSourceSchema(directory, { include: ["schema.ts"] }))
      .rejects.toThrow(`Cannot parse '${file}'`)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("pull inserts exports outside comments on empty export lists", async () => {
  const directory = await mkdtemp(join(process.cwd(), "test/.tmp-catalog-empty-"))
  try {
    const file = join(directory, "schema.ts")
    const source = { include: ["schema.ts"] }
    await Bun.write(file, `
import { Table, Column } from "effect-qb"
const logs = Table.make("logs", { id: Column.int() })
export /* { preserved } */ { /* exported here */ }
`)
    const original = await discoverSourceSchema(directory, source)
    const database = {
      ...original.model,
      tables: [...original.model.tables, toTableModel(Table.make("items", { id: Column.int() }))]
    }
    const plan = await planPostgresPull(directory, source, original, database)
    const updated = plan.updates[0]!.after
    expect(updated).toContain("export /* { preserved } */ { items /* exported here */ }")
    await Bun.write(file, updated)
    expect((await import(file)).items).toBeDefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
