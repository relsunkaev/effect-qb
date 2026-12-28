import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { Casing, Column } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { discoverSourceSchema } from "../../../packages/database/src/internal/postgres-source-discovery.js"
import { applyPullPlan, planPostgresPull } from "../../../packages/database/src/postgres/pull.js"
import {
  diffSequences, renderSequenceExpression
} from "../../../packages/database/src/internal/postgres-sequences.js"

const model = Pg.Metadata.fromDiscoveredValues
const empty = model([])

test("name casing, direction and full-precision bounds survive metadata extraction", () => {
  const schema = Pg.Schema.make("AuditLog").pipe(Casing.withCasing({ schemas: "snake_case", sequences: "snake_case" }))
  const next = schema.sequence("NextValue", { increment: -2, cache: 8 })
  const [sequence] = model([next]).sequences!
  expect(sequence).toEqual({
    kind: "sequence", name: "next_value", schemaName: "audit_log", managed: true,
    dataType: "bigint", min: "-9223372036854775808", max: "-1", start: "-1",
    increment: "-2", cache: "8", cycle: false
  })
  expect<string>(next.qualifiedName()).toEqual("audit_log.next_value")
  const source = renderSequenceExpression(sequence!, "audit")
  expect(source).toContain('audit.sequence("next_value", ')
  const options = JSON.parse(source.slice(source.indexOf("{"), -1))
  expect(Pg.Metadata.toSequenceModel(schema.sequence("NextValue", options))).toEqual(sequence!)
  expect(renderSequenceExpression(Pg.Metadata.toSequenceModel(Pg.sequence("id_seq")))).toBe('Pg.sequence("id_seq")')
})

test("sequence definitions validate values before rendering any SQL", () => {
  expect(() => Pg.sequence("é".repeat(32))).toThrow(/1–63 bytes/)
  expect(() => Pg.sequence("counter", "a".repeat(64))).toThrow(/1–63 bytes/)
  expect(() => Pg.sequence("counter", { increment: 0 })).toThrow(/increment/)
  expect(() => Pg.sequence("counter", { cache: -2 })).toThrow(/cache/)
  expect(() => Pg.sequence("counter", { start: 10, min: 15 })).toThrow(/start/)
  expect(() => Pg.sequence("counter", { max: 32768, dataType: "smallint" })).toThrow(/bounds/)
  expect(() => Pg.sequence("counter", { min: 2, max: 2 })).toThrow(/bounds/)
  expect(() => Pg.sequence("counter", { max: 9223372036854775808n })).toThrow(/bigint/)
  expect(() => Pg.sequence("counter", { max: 9007199254740992 })).toThrow(/safe integer/)
  expect(() => Pg.sequence("counter", { increment: "1; select 2" as never })).toThrow(/integer/)
  expect(() => Pg.sequence("counter", { dataType: "invalid" as never })).toThrow(/options/)
})

test("source metadata rejects duplicate physical sequence identities before planning", () => {
  const schema = Pg.Schema.make("billing", { casing: { sequences: "snake_case" } })
  const ids = schema.sequence("OrderIds")
  expect(() => model([ids, schema.sequence("order_ids", { start: 12 })])).toThrow(/Duplicate discovered sequence/)
  expect(() => model([ids, schema.table("order_ids", { n: Column.int() })])).toThrow(/billing.order_ids/)
  const other = Pg.sequence("order_ids", "other")
  expect(model([ids, other]).sequences).toHaveLength(2)
})

test("pull round-trips managed sequence settings and leaves external references alone", async () => {
  const dir = await mkdtemp(join(import.meta.dir, ".tmp-sequence-pull-"))
  try {
    const source = { include: ["*.ts"] }
    await Bun.write(join(dir, "counters.ts"), [
      'import * as Pg from "effect-qb/postgres"',
      'const billing = Pg.Schema.make("billing")',
      'export const invoices = billing.sequence("invoices", { start: 4 })',
      'export const visitors = Pg.sequence("visitors", { managed: false })'
    ].join("\n"))
    const database = model([
      Pg.sequence("invoices", "billing", { start: "9007199254740993", managed: false }),
      Pg.sequence("visitors", { cache: 8, managed: false }),
      Pg.sequence("other", { managed: false })
    ])
    const discovered = await discoverSourceSchema(dir, source)
    const plan = await planPostgresPull(dir, source, discovered, database)
    expect(plan.updates).toHaveLength(1)
    await applyPullPlan(plan)
    const updated = await discoverSourceSchema(dir, source)
    expect(updated.model.sequences).toMatchObject([
      { name: "invoices", schemaName: "billing", start: "9007199254740993", managed: true },
      { name: "visitors", cache: "1", managed: false }
    ])
    expect((await planPostgresPull(dir, source, updated, database)).updates).toHaveLength(0)
    expect(planPostgresSchemaDiff(updated.model, database).changes).toHaveLength(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("quoted sequence names stay intact in table defaults and migrations", () => {
  const schema = Pg.Schema.make("tenant.a")
  const sequence = schema.sequence('Shared"ID', { dataType: "integer", min: 4, start: 5, cycle: true })
  const table = schema.table("users", {
    id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(sequence))),
    other: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(schema.sequence("cast(x as date)  y's"))))
  })
  const source = model([table, sequence])
  expect(source.tables[0]?.columns[0]?.defaultSql).toContain(`'"tenant.a"."Shared""ID"'`)
  expect(source.tables[0]?.columns[1]?.defaultSql).toContain(`'"tenant.a"."cast(x as date)  y''s"'`)
  expect(planPostgresSchemaDiff(source, empty).changes.filter(c => c.kind === "createSequence")).toMatchObject([{
    kind: "createSequence", safe: true,
    sql: 'create sequence "tenant.a"."Shared""ID" as integer increment by 1 minvalue 4 maxvalue 2147483647 start with 5 cache 1 cycle',
    rollbackSql: 'drop sequence "tenant.a"."Shared""ID"'
  }])
})

test("sequence dependencies order creation, reverse on removal, and normalize observed defaults", () => {
  const app = Pg.Schema.make("billing")
  const ids = app.sequence("z_ids", { start: 9007199254740993n })
  const table = app.table("a_items", {
    id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(ids)))
  })
  const desired = model([table, ids])
  const up = planPostgresSchemaDiff(desired, empty)
  expect(up.safeChanges.map(change => change.kind)).toEqual(["createSchema", "createSequence", "createTable"])
  expect(up.safeChanges[1]?.sql).toContain("start with 9007199254740993")
  expect(planPostgresSchemaDiff(empty, desired).changes.map(change => change.kind))
    .toEqual(["dropTable", "dropSequence"])
  const { normalize, normalizeDdlExpressionSql, parseExpression } = Pg.SchemaExpression
  const defaultSql = normalizeDdlExpressionSql(normalize(parseExpression("nextval('billing.z_ids'::regclass)")))
  const observed = {
    ...desired,
    sequences: desired.sequences!.map(sequence => ({ ...sequence, managed: false })),
    tables: desired.tables.map(table => ({
      ...table, columns: table.columns.map(column => ({ ...column, defaultSql }))
    }))
  }
  expect(planPostgresSchemaDiff(desired, observed).changes).toEqual([])
  expect(planPostgresSchemaDiff(model([app.sequence("external", { managed: false })]), empty).changes).toEqual([])
})

test("do not alter or drop external sequences or restart counters", () => {
  const desired = model([Pg.sequence("counter", { cache: 4, start: 9 })])
  const unmanaged = model([Pg.sequence("counter", { managed: false })])
  expect(diffSequences(unmanaged, empty)).toEqual([])
  expect(diffSequences(empty, unmanaged)).toEqual([])
  expect(diffSequences(unmanaged, desired)).toEqual([])
  expect(diffSequences(desired, desired)).toEqual([])
  const [alter] = planPostgresSchemaDiff(desired, unmanaged).changes
  expect(alter).toMatchObject({ kind: "alterSequence", safe: true })
  expect(alter?.sql).toContain("start with 9 cache 4")
  expect(alter?.sql).not.toContain("restart")
  expect(alter?.rollbackSql).toContain("start with 1 cache 1")
  expect(diffSequences(model([Pg.sequence("counter", { cycle: true })]), desired)[0]?.safe).toBe(false)
  const [drop] = planPostgresSchemaDiff(empty, desired).changes
  expect(drop).toMatchObject({ kind: "dropSequence", safe: false, destructive: true })
  expect(drop?.rollbackSql).toBeUndefined()
})
