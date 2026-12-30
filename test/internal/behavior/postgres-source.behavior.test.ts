import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import { Column, Table } from "#standard"
import * as Pg from "#postgres"
import { toTableModel } from "effect-qb/postgres/metadata"
import { runNodePlatform } from "../../../packages/database/src/internal/node-platform.js"
import { discoverSourceSchema, discoverSourceSchemaEffect } from "../../../packages/database/src/internal/postgres-source-discovery.js"
import { planPostgresPull, planPostgresPullEffect } from "../../../packages/database/src/postgres/pull.js"

const source = { include: ["**/*"] }
const withSchema = async (contents: string, check: (cwd: string) => Promise<void>) => {
  const cwd = await mkdtemp(join(process.cwd(), "test/.tmp-source-"))
  try {
    await Bun.write(join(cwd, "schema.ts"), contents)
    await check(cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

const logs = `
import { Table, Column } from "effect-qb"
export const logs = Table.make("logs", { id: Column.int() })
`

test("optional calls preserve schema builders and table classes", () => withSchema(`
import * as Pg from "effect-qb/postgres"
import { Table, Column } from "effect-qb"
const shop = Pg.Schema?.make("shop")
const audit = Pg.Schema.make?.("audit").pipe(x => x)
export const items = shop.table("items", { id: Column.int() })
export const events = audit.table("events", { id: Column.int() })
export class Users extends Table?.Class<Users>("users")({ id: Column.int() }) {}
`, async (cwd) => {
  const discovered = await discoverSourceSchema(cwd, source)
  expect(discovered.model.tables.map(t => [t.schemaName ?? "public", t.name])).toEqual([
    ["shop", "items"], ["audit", "events"], ["public", "users"]
  ])
}))

test("valid CommonJS files can share a source glob with schema files", () => withSchema(logs, async (cwd) => {
  await Bun.write(join(cwd, "helper.cjs"), "if (!module.parent) return;")
  await Bun.write(join(cwd, "helper.cts"), "if (!module.parent) return;")
  const discovered = await discoverSourceSchema(cwd, source)
  expect(discovered.model.tables.map(t => t.name)).toEqual(["logs"])
}))

test("a pipeline with both an enum and a table has no unambiguous declaration", () => withSchema(`
import { Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
const state = Pg.enum("state", ["new"]).pipe(x => x)
const mixed = Pg.enum("kind", ["new"]).pipe(k => Table.make("items", { kind: k.column() }))
`, async (cwd) => {
  const discovered = await discoverSourceSchema(cwd, source)
  expect(discovered.declarations.map(d => d.identifier)).toEqual(["state"])
}))

test("pull reserves ambient function names", () => withSchema(logs + "declare function items(): void\n", async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const tables = [...before.model.tables, toTableModel(Table.make("items", { id: Column.int() }))]
  const plan = await planPostgresPull(cwd, source, before, { ...before.model, tables })
  expect(plan.updates[0]!.after).toContain('const items_2 = Table.make("items"')
}))

test("pull reserves hoisted module variables but skips function-local names", () => withSchema(`
if (true) { var Pg = 42 }
export function unrelated() { const Schema = 1; return Schema }
export { Pg as existing }
${logs}
`, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const updated = (await planPostgresPull(cwd, source, before, before.model)).updates[0]!.after
  expect(updated).toContain('import * as Pg_2 from "effect-qb/postgres"')
  expect(updated).toContain('import * as Schema from "effect/Schema"')
  await Bun.write(join(cwd, "schema.ts"), updated)
  const after = await discoverSourceSchema(cwd, source)
  expect((await planPostgresPull(cwd, source, after, before.model)).updates).toEqual([])
}))

test("pull reserves type-only imports and TypeScript namespaces for extension bindings", () => withSchema(`
import type * as Vector from "effect-qb/postgres/vector"
namespace Vector_2 { export const width = 3 }
import Vector_3 = Vector_2
${logs}
`, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const table = before.model.tables[0]!
  const model = {
    ...before.model,
    extensions: [{ kind: "extension", name: "vector", schemaName: "tools", version: "1", types: ["vector"] }] as const,
    tables: [{ ...table, columns: [...table.columns, {
      name: "point", typeKind: "b" as const, typeSchema: "tools", dbTypeKind: "vector", ddlType: "tools.vector(3)",
      nullable: false, generated: false, hasDefault: false
    }] }]
  }
  const plan = await planPostgresPull(cwd, source, before, model)
  const updated = plan.updates[0]!.after
  expect(updated).toContain('import type * as Vector from "effect-qb/postgres/vector"')
  expect(updated).toContain('import * as Vector_4 from "effect-qb/postgres/vector"')
  expect(updated).toContain('Vector_4.make("tools").column(3)')
  await Bun.write(join(cwd, "schema.ts"), updated)
  const after = await discoverSourceSchema(cwd, source)
  expect((await planPostgresPull(cwd, source, after, model)).updates).toEqual([])
}))

test("pull keeps an extension called Pg distinct from existing schema and column aliases", () => withSchema(`
import * as Pg from "effect-qb/postgres/full-text"
import * as Database from "effect-qb/postgres"
import { Table as T, Column as C } from "effect-qb"
export const { Table, Column } = { Table: "Table.make", Column: "Column.text" }
export const logs = T.make("logs", { Pg: Pg.vectorColumn(), Column: C.text(), Table: Database.Column.int8() })
`, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const plan = await planPostgresPull(cwd, source, before, before.model)
  const updated = plan.updates[0]!.after
  expect(updated).toContain('T.make("logs"')
  expect(updated).toContain("Pg: Pg.vectorColumn()")
  expect(updated).toContain("Column: C.text()")
  expect(updated).toContain("Table: Database.Column.int8()")
  expect(updated).toContain('{ Table: "Table.make", Column: "Column.text" }')
  await Bun.write(join(cwd, "schema.ts"), updated)
  const after = await discoverSourceSchema(cwd, source)
  expect((await planPostgresPull(cwd, source, after, before.model)).updates).toEqual([])
}))

test("pull keeps index callbacks from shadowing an imported namespace", () => withSchema(`
import * as Pg from "effect-qb/postgres/trigram"
import * as table from "effect-qb/postgres"
${logs}
`, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const model = {
    ...before.model,
    tables: [{
      ...toTableModel(Table.make("logs", { id: Column.int(), label: Column.text() })),
      options: [{ kind: "index", name: "by_label", keys: [
        { kind: "column", column: "id" },
        { kind: "expression", expression: Pg.SchemaExpression.fromSql("lower(label)") }
      ] }] as const
    }]
  }
  const updated = (await planPostgresPull(cwd, source, before, model)).updates[0]!.after
  expect(updated).toContain("table.Index.keys((table_2) => [{ column: table_2.id }")
  expect(updated).toContain("table.Function.lower(")
  await Bun.write(join(cwd, "schema.ts"), updated)
  const after = await discoverSourceSchema(cwd, source)
  expect((await planPostgresPull(cwd, source, after, model)).updates).toEqual([])
}))

test("dropping an extension column preserves its import when user code still references it", () => withSchema(`
import * as Vector from "effect-qb/postgres/vector"
import { Table, Column } from "effect-qb"
export function point() { return Vector.column(3) }
export const logs = Table.make("logs", { id: Column.int(), point: Vector.column(3) })
`, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const tables = [toTableModel(Table.make("logs", { id: Column.int() }))]
  const plan = await planPostgresPull(cwd, source, before, { ...before.model, tables })
  const updated = plan.updates[0]!.after
  expect(updated).toContain('import * as Vector from "effect-qb/postgres/vector"')
  expect(updated).toContain("return Vector.column(3)")
  expect(updated).not.toContain("point: Vector.column(3)")
}))

test("callers can recover from source syntax errors during discovery and pull", () => withSchema(logs, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const tables = [...before.model.tables, toTableModel(Table.make("items", { id: Column.int() }))]
  const file = join(cwd, "schema.ts")
  await Bun.write(file, logs + "const broken = (")
  const expected = expect.objectContaining({ message: expect.stringContaining(`Cannot parse '${file}'`) })
  expect(await runNodePlatform(Effect.flip(discoverSourceSchemaEffect(cwd, source)))).toEqual(expected)
  const pull = planPostgresPullEffect(cwd, source, before, { ...before.model, tables })
  expect(await runNodePlatform(Effect.flip(pull))).toEqual(expected)
}))

test("pull recognizes foreign key assignments through an aliased standard import", () => withSchema(`
import { Table, Column, ForeignKey as FK } from "#standard"
export const ForeignKey = "reserved"
let nodes = Table.make("nodes", { id: Column.int(), parent: Column.int() })
nodes = nodes.pipe(FK.make(t => t.parent, () => nodes.id))
export { nodes }
`, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const updated = (await planPostgresPull(cwd, source, before, before.model)).updates[0]!.after
  expect(updated.match(/nodes = nodes\.pipe\(/g)).toHaveLength(1)
  expect(updated).toContain("nodes = nodes.pipe(FK.make(")
  await Bun.write(join(cwd, "schema.ts"), updated)
  const after = await discoverSourceSchema(cwd, source)
  expect((await planPostgresPull(cwd, source, after, before.model)).updates).toEqual([])
}))

test("pull removes an optional assignment when its foreign key is dropped", () => withSchema(`
import { Column, Table, ForeignKey, PrimaryKey } from "effect-qb"
const parents = Table.make("parents", { id: Column.int() }).pipe(PrimaryKey.make(t => t.id))
let children = Table.make("children", { parentId: Column.int() })
children = children?.pipe(ForeignKey.make(t => t.parentId, () => parents.id))
export { children, parents }
`, async (cwd) => {
  const before = await discoverSourceSchema(cwd, source)
  const tables = before.model.tables.map(t => t.name === "children" ? { ...t, options: [] } : t)
  const model = { ...before.model, tables }
  const plan = await planPostgresPull(cwd, source, before, model)
  const updated = plan.updates[0]!.after
  expect(updated).not.toContain("children?.pipe")
  await Bun.write(join(cwd, "schema.ts"), updated)
  const after = await discoverSourceSchema(cwd, source)
  expect((await planPostgresPull(cwd, source, after, model)).updates).toEqual([])
}))
