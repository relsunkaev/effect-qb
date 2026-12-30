import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Index, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { unsafeAny } from "../../helpers/unsafe.ts"

const inventory = Table.make("inventory", { code: Column.text(), amount: Column.int() })
const archive = Pg.Schema.make("archive").table("inventory", { code: Column.text(), amount: Column.int() })
const raw = (spec: object) => inventory.pipe(Table.option(unsafeAny({ kind: "index", ...spec })))

test("indexes require exactly one key form and a separate CREATE INDEX statement", () => {
  for (const invalid of [
    {}, { columns: [] }, { keys: [] }, { columns: ["code"], keys: [{ kind: "column", column: "code" }] },
    { keys: [{ kind: "expression", column: "code", expression: Query.literal(1) }] }
  ]) expect(() => raw(invalid)).toThrow(/index/i)
  expect(() => inventory.pipe(Index.make(t => t.code).pipe(
    Pg.Index.keys(t => [unsafeAny({ column: t.code, expression: t.amount })])
  ))).toThrow(/exactly one/)
  const table = inventory.pipe(Index.make(t => t.code).pipe(Index.named("inventory_lookup")))
  const renderer = Pg.Renderer.make()
  expect(renderer.render(Query.createTable(table)).sql).not.toContain("inventory_lookup")
  expect(renderer.render(Query.createIndex(table, "code", { name: "inventory_lookup" })).sql)
    .toBe('create index "inventory_lookup" on "inventory" ("code")')
})

test("INCLUDE resolves after the field map and final key selectors are known", () => {
  const included: readonly string[] = ["missing"]
  expect(() => Table.make("inventory", {
    code: Column.text().pipe(Pg.Column.index({ include: included }))
  })).toThrow(/inventory.missing/)
  // PostgreSQL itself accepts duplicate INCLUDE columns. Remove redundancy only on request.
  expect(raw({ columns: ["code"], include: ["code", "amount", "amount"] })[Table.OptionsSymbol])
    .toContainEqual({ kind: "index", columns: ["code"], include: ["code", "amount", "amount"] })
  const options = (include: readonly string[]) => Pg.Index.checkedColumn({ include })
  for (const include of [["amount", "amount"], ["code"]]) {
    expect(() => Table.make("inventory", {
      code: Column.text().pipe(options(include)), amount: Column.int()
    })).toThrow(/Repeated index INCLUDE/)
  }
  const indexed = inventory.pipe(Index.make(t => t.code).pipe(
    Pg.Index.include(t => t.code), Pg.Index.checked(), Pg.Index.key(t => t.amount)
  ))
  expect(indexed[Table.OptionsSymbol][0]).toMatchObject({ keys: [{ column: "amount" }], include: ["code"] })
})

test("index expressions and partial predicates use immutable local scalars", () => {
  const other = Table.make("different", { code: Column.text() })
  const source = Query.select({ amount: inventory.amount }).pipe(Query.from(inventory))
  for (const [expression, reason] of [
    [Query.scalar(source), /subquery/],
    [Pg.Function.lower(other.code), /foreign column/],
    [Pg.Function.lower(archive.code), /foreign schema/],
    [Pg.Function.now(), /immutable/],
    [Pg.Function.sum(inventory.amount), /scalar/],
    [Query.rowNumber({ orderBy: [{ value: inventory.amount }] }), /scalar/]
  ] as const) {
    expect(() => raw({ keys: [{ kind: "expression", expression }] })).toThrow(reason)
  }
  expect(() => raw({ columns: ["code"], predicate: Query.literal(42) })).toThrow(/Boolean/)
  expect(() => Table.make("inventory", {
    code: Column.text().pipe(Pg.Column.index({ predicate: unsafeAny(Query.literal(42)) }))
  })).toThrow(/Boolean/)
  expect(() => raw({ columns: ["code"], predicate: Query.isNotNull(Pg.Function.now()) })).toThrow(/immutable/)
  const indexed = inventory.pipe(Index.make(t => t.code).pipe(
    Pg.Index.keys(t => [{ expression: Pg.Function.lower(t.code) }]),
    Pg.Index.where(Query.gt(inventory.amount, 0))
  ))
  expect(() => Pg.Schema.make("archive").withSchema(indexed)).not.toThrow()
})

test("checked indexes validate the method, class, sort order, collation, uniqueness and includes", () => {
  const check = (spec: object) =>
    inventory.pipe(Table.option(unsafeAny({ kind: "index", ...spec })).pipe(Pg.Index.checked()))
  expect(() => check({ columns: ["code"], method: "gin" })).toThrow(/operator class/)
  expect(() => check({ columns: ["code"], method: "hash", unique: true })).toThrow(/unique/)
  expect(() => check({ columns: ["code", "amount"], method: "hash" })).toThrow(/one key/)
  expect(() => check({ columns: ["code"], method: "brin", include: ["amount"] })).toThrow(/INCLUDE/)
  for (const key of [{ order: "desc" }, { nulls: "first" }]) {
    expect(() => check({ method: "hash", keys: [{ kind: "column", column: "amount", ...key }] })).toThrow(/sort/)
  }
  expect(() => check({ keys: [{ kind: "column", column: "amount", collation: "C" }] })).toThrow(/collation/)
  expect(() => check({ keys: [{ kind: "expression", expression: Pg.Function.lower(inventory.code), operatorClass: "int4_ops" }] }))
    .toThrow(/operator class/)
  expect(() => check({ method: "brin", keys: [{ kind: "column", column: "amount", operatorClass: "int4_minmax_ops" }] }))
    .not.toThrow()
  expect(() => check({ method: "spgist", columns: ["code"], include: ["amount"] })).not.toThrow()
  expect(() => check({ keys: [{ kind: "column", column: "code", collation: "C", operatorClass: "text_pattern_ops" }] }))
    .not.toThrow()
  expect(() => Table.make("docs", {
    payload: Pg.Column.jsonb(Schema.String).pipe(Pg.Index.checkedColumn({ method: "gin", operatorClass: "jsonb_path_ops" }))
  })).not.toThrow()
})

test("an extension class is tied to its method and installed input type", () => {
  const trgm = Pg.Extension.install({ name: "pg_trgm", schema: "search", version: "1.6" })
  const ops = trgm.operatorClass({ name: "gin_trgm_ops", method: "gin", input: Type.text() })
  const spec = { method: "gin", operatorClass: ops.name }
  expect(() => Table.make("docs", { code: Column.text().pipe(Pg.Index.checkedColumn(spec)) })).toThrow(/operator class/)
  const validated = Pg.Index.checkedColumn(spec, { operatorClasses: [ops] })
  expect(() => Table.make("docs", { code: Column.text().pipe(validated) })).not.toThrow()
  expect(() => Table.make("docs", { id: Column.int().pipe(validated) })).toThrow(/operator class/)
  const install = (version: string) => Pg.Extension.install({ name: "search", schema: "ext", version })
  const definition = { name: "label", schema: Schema.String }
  const v1 = install("1").type(definition)
  const v2 = install("2").type(definition)
  const labelOps = install("1").operatorClass({ name: "label_ops", method: "btree", input: v1 })
  const labelIndex = Pg.Index.checkedColumn({ operatorClass: labelOps.name }, { operatorClasses: [labelOps] })
  expect(() => Table.make("docs", { label: v1.column().pipe(labelIndex) })).not.toThrow()
  expect(() => Table.make("docs", { label: v2.column().pipe(labelIndex) })).toThrow(/operator class/)
})
