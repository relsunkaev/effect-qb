import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import { Column, Table } from "#standard"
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
