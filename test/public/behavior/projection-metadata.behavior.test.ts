import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import * as Schema from "effect/Schema"
import { Column, Projection, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Sqlite from "effect-qb/sqlite"

const customers = Table.make("customers", {
  id: Column.int(),
  name: Column.text(),
  profile: Column.json(Schema.Struct({ score: Schema.NumberFromString }))
})
const invoices = Table.make("invoices", { customer: Column.int(), amount: Column.int() })

test("unbound column definitions expose their codec before table binding", () => {
  const citext = Pg.Type.define({ name: "citext", extension: "citext", schema: Schema.String })
  expect(Projection.describe(citext.column()).extensions).toEqual(["citext"])
  const count = Column.text().pipe(Column.schema(Schema.NumberFromString), Column.nullable)
  const description = Projection.describe(count)
  expect(description.dependencies).toEqual([])
  expect(description.requirements).toEqual([])
  expect(description.extensions).toEqual([])
  expect(description.nullability).toBe("maybe")
  const accepts = Schema.is(description.resultSchema)
  expect(accepts(null)).toBe(true)
  expect(accepts(2)).toBe(true)
  expect(accepts("2")).toBe(false)
  expect(Projection.describe(Table.make("totals", { count }).count).codec).toBe(description.codec)
})

test("a standalone expression and a projected leaf share the same codec and origin", () => {
  const value = Projection.describe(customers.profile)
  expect(Projection.describe(customers.profile)).toBe(value)
  expect(value.origin).toEqual({ kind: "column", tableName: "customers", columnName: "profile" })
  expect(Object.isFrozen(value.origin)).toBe(true)
  expect(Schema.is(value.resultSchema)({ score: 2 })).toBe(true)
  expect(Schema.is(value.resultSchema)({ score: "2" })).toBe(false)
  const selection = Q.select({ item: { profile: Q.as(customers.profile, "data") } }).pipe(Q.from(customers))
  const projection = Projection.compile(selection)
  const column = projection.columns[0]!
  expect(column.codec).toBe(value.codec)
  expect(column.origin).toEqual(value.origin)
  expect(column.alias).toBe("data")
  expect(column.path).toEqual(["item", "profile"])
  expect(projection.decode(Pg.Renderer.make().render(selection), { data: { score: "2" } }))
    .toEqual({ item: { profile: { score: 2 } } })
})

test("requirements belong to selected expressions, including operands and subqueries", () => {
  const source = Q.select({ id: customers.id }).pipe(
    Q.from(customers), Q.where(Q.regexMatch(customers.name, "private"))
  )
  const matches = Q.compareAny(invoices.customer, source, "eq")
  const details = Projection.describe(matches)
  expect(details.requirements).toEqual(["quantifiedComparison", "regex"])
  const plan = Q.select({
    id: invoices.customer,
    matches,
    nested: { score: Trigram.similarity(customers.name, "private") }
  }).pipe(Q.from(invoices), Q.leftJoin(customers, Q.eq(invoices.customer, customers.id)))
  const compiled = Projection.compile(plan)
  const [id, match, score] = compiled.columns
  expect(id?.requirements).toEqual([])
  expect(match?.requirements).toEqual(details.requirements)
  expect(match?.requirements).toBe(match?.requirements)
  expect(match?.extensions).toEqual([])
  expect(score?.extensions).toEqual(["pg_trgm"])
  expect(score?.requirements).toEqual([])
  expect(score?.nullability).toBe("maybe")
  expect(compiled.metadata).toEqual({
    dependencies: ["invoices", "customers"],
    requirements: ["quantifiedComparison", "regex"],
    extensions: ["pg_trgm"]
  })
  expect(Projection.compile(source).metadata.requirements).toEqual([])
  expect(compiled.metadata).toBe(compiled.metadata)
  expect(JSON.stringify(compiled.metadata)).not.toContain("private")
  for (const value of [compiled.metadata, compiled.metadata.dependencies, match!.requirements, score!.extensions]) {
    expect(Object.isFrozen(value)).toBe(true)
  }
})

test("UNION metadata combines corresponding expressions without leaking to siblings", () => {
  const source = Q.select({ id: customers.id }).pipe(Q.from(customers))
  const regex = source.pipe(Q.where(Q.regexMatch(customers.name, "private")))
  const similar = source.pipe(Q.where(Trigram.matches(customers.name, "private")))
  const matching = (plan: typeof regex | typeof similar) =>
    Q.select({ id: invoices.customer, ok: Q.exists(plan) }).pipe(Q.from(invoices))
  const result = Projection.compile(Q.unionAll(matching(regex), matching(similar)))
  expect(result.columns[0]?.extensions).toEqual([])
  expect(result.columns[0]?.requirements).toEqual([])
  expect(result.columns[1]?.extensions).toEqual(["pg_trgm"])
  expect(result.columns[1]?.requirements).toEqual(["regex"])
  expect(result.metadata).toEqual({ dependencies: ["invoices"], requirements: ["regex"], extensions: ["pg_trgm"] })
})

test("grouped left joins preserve PostgreSQL aggregate types in metadata, schema and decoder", () => {
  const total = Pg.Function.sum(invoices.amount)
  const summary = Q.select({ customer: { id: customers.id, name: customers.name }, total }).pipe(
    Q.from(customers), Q.leftJoin(invoices, Q.eq(customers.id, invoices.customer)), Q.groupBy(customers.id, customers.name)
  )
  const projection = Projection.compile(summary)
  const aggregate = projection.columns[2]!
  expect(aggregate.kind).toBe("aggregate")
  expect(aggregate.dbType.kind).toBe("int8")
  expect(aggregate.nullability).toBe("maybe")
  expect(aggregate.dependencies).toEqual(["invoices"])
  expect(aggregate.kind).toBe(Projection.describe(total).kind)
  const row = { customer: { id: 1, name: "Mina" }, total: "15" }
  const rendered = Pg.Renderer.make().render(summary)
  const result = projection.decode(rendered, { customer__id: 1, customer__name: "Mina", total: "15" })
  expect(result.customer).toEqual(row.customer)
  expect(String(result.total)).toBe("15")
  const isSummary = Schema.is(Q.resultSchema(summary))
  expect(isSummary(result)).toBe(true)
  expect(isSummary({ ...row, total: null })).toBe(true)
  expect(isSummary({ ...row, total: 15 })).toBe(false)
  expect(isSummary({ ...row, customer: null })).toBe(false)
})

test("SQLite NOCASE preserves the stored spelling unless exact equality is asserted", () => {
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec("create table labels (label text collate nocase not null); insert into labels values ('Open')")
    const labels = Table.make("labels", { label: Column.text() })
    const plan = Q.select({ label: labels.label }).pipe(Q.from(labels), Q.where(Q.eq(labels.label, "open")))
    const rendered = Sqlite.Renderer.make().render(plan)
    const rows = sqlite.query<Projection.FlatRow, string[]>(rendered.sql).all(...rendered.params.map(String))
    const compiled = Projection.compile(plan)
    expect(rows).toEqual([{ label: "Open" }])
    expect(compiled.decodeRows(rendered, rows)).toEqual([{ label: "Open" }])
    expect(Schema.is(compiled.schema)(rows[0])).toBe(true)
    const exact = Table.make("labels", { label: Column.text().pipe(Column.exactStringEquality) })
    const exactPlan = Q.select({ label: exact.label }).pipe(Q.from(exact), Q.where(Q.eq(exact.label, "open")))
    const strict = Projection.compile(exactPlan)
    expect(() => strict.decodeRows(Sqlite.Renderer.make().render(exactPlan), rows)).toThrow(expect.objectContaining({
      _tag: "RowDecodeError", stage: "schema", projection: { alias: "label", path: ["label"] }
    }))
    expect(Schema.is(strict.schema)(rows[0])).toBe(false)
    expect(Schema.is(strict.schema)({ label: "open" })).toBe(true)
  } finally {
    sqlite.close()
  }
})
