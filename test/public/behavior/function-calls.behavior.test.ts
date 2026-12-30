import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Analysis, Column, Query as Q, Scalar, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const refs = Table.make("refs", {
  sequence: Column.text(),
  optional: Column.text().pipe(Column.nullable),
  flag: Column.boolean(),
  uuid: Column.uuid()
})
const date = new Date("2024-04-10T12:15:19.123Z")

test("nextval carries its actual argument, write capability, result schema and aggregation", () => {
  const next = Pg.Function.nextVal(refs.sequence)
  const optional = Pg.Function.nextVal(refs.optional)
  const grouped = Pg.Function.nextVal(Q.max(refs.sequence))
  const pg = Pg.Renderer.make()
  expect(next[Scalar.TypeId]).toMatchObject({
    dialect: "postgres", dbType: { kind: "int8" }, kind: "scalar",
    nullability: "never", dependencies: { refs: true }
  })
  expect(optional[Scalar.TypeId].nullability).toBe("maybe")
  expect(grouped[Scalar.TypeId].kind).toBe("aggregate")
  expect(() => pg.render(Q.select({ next }) as never)).toThrow()
  const plan = Q.select({ next, optional, absent: Pg.Function.nextVal(null) }).pipe(Q.from(refs))
  expect(Analysis.capabilities(plan)).toEqual(["read", "write"])
  const accepts = Schema.is(Q.resultSchema(plan))
  expect(accepts({ next: "9", optional: null, absent: null })).toBe(true)
  expect(accepts({ next: "invalid", optional: null, absent: null })).toBe(false)
  const qualified = Q.select({ id: Pg.Function.call("pg_catalog.nextval", "ids") })
  expect(pg.render(qualified).sql).toContain("pg_catalog.nextval(")
  expect(Analysis.capabilities(qualified)).toEqual(["read", "write"])
  const statement = Statement.make({ seq: refs.sequence }, p => Q.select({ n: Pg.Function.nextVal(p.seq) }))
  expect(Pg.Compiler.compile(statement).bind({ seq: "ids" }).params).toEqual(["ids"])
})

test("JavaScript callers cannot bypass sequence and built-in argument validation", () => {
  for (const arg of [true, "", Q.literal(""), "invalid\0name", refs.flag, refs.uuid, My.Function.lower("ids")]) {
    expect(() => Pg.Function.nextVal(arg as never)).toThrow(TypeError)
  }
  expect(() => Pg.Function.call("NEXTVAL", false as never)).toThrow(TypeError)
  const call = Pg.Function.call as (name: string, ...args: unknown[]) => unknown
  for (const args of [
    ["bogus", date], ["year", true], ["hour", Pg.Function.currentDate()],
    ["timezone", Pg.Function.localTimestamp()], [refs.sequence, date], ["year"], ["month", date, true]
  ]) expect(() => call("extract", ...args)).toThrow(TypeError)
  expect(() => call("array", 1, false)).toThrow(TypeError)
  expect(() => call("array")).toThrow(TypeError)
  expect(() => call("CURRENT_DATE", date)).toThrow(TypeError)
  expect(() => call("lower", refs.uuid)).toThrow(TypeError)
  expect(() => call("pg_catalog.invalid-name", refs.uuid)).toThrow(TypeError)
  expect(() => call("extract", "year", Sq.Function.currentDate())).toThrow(TypeError)
})

test("recognized generic calls preserve dialect and result metadata, opaque routines stay opaque", () => {
  const year = Pg.Function.call("EXTRACT", Q.literal("YEAR"), Q.literal(date))
  const plan = Q.select({ year, missing: Pg.Function.call("extract", "epoch", null) })
  expect(Q.analyze(plan)).toMatchObject({ dialects: ["postgres"], capabilities: ["read"], parameters: 1 })
  expect(Pg.Renderer.make().render(plan).params).toEqual([date])
  expect(year[Scalar.TypeId]).toMatchObject({ dialect: "postgres", dbType: { kind: "numeric" } })
  expect(Schema.is(Q.resultSchema(plan))({ year: "2024", missing: null })).toBe(true)
  expect(Schema.is(Q.resultSchema(plan))({ year: 2024, missing: null })).toBe(false)
  const custom = Q.select({ value: Pg.Function.call("app.refresh_data", "item") })
  expect(Analysis.capabilities(custom)).toEqual(["read", "opaque"])
  const opaque = Q.select({ value: Sq.Function.call("nextval", "ids"), id: Sq.Function.call("uuid_generate_v4") })
  expect(Q.analyze(opaque)).toMatchObject({ capabilities: ["read", "opaque"], extensions: [] })
  expect(Q.analyze(Q.select({ id: Pg.Function.call("uuid_generate_v4") })).extensions).toContain("uuid-ossp")
  const document = Table.make("documents", {
    doc: Column.json(Schema.NullOr(Schema.Number)), missing: Column.int().pipe(Column.nullable)
  })
  const insert = Q.insert(document, { doc: null, missing: null })
  expect(Pg.Renderer.make().render(insert).params).toEqual(["null"])
  expect(Analysis.parameters(insert)).toBe(1)
})

test("SQLite temporal transport runs after custom driver mappings and respects date codecs", () => {
  const select = Q.select({ at: Q.literal(date) })
  expect(Sq.Renderer.make().render(select).params).toEqual(["2024-04-10T12:15:19.123"])
  const custom = Sq.Renderer.make({ valueMappings: { timestamp: { toDriver: () => 123 } } })
  expect(custom.render(select).params).toEqual([123])
  const dates = Table.make("dates", {
    day: Column.date().pipe(Column.schema(Schema.DateFromString)),
    time: Column.timestamp().pipe(Column.schema(Schema.DateFromString))
  })
  expect(Sq.Renderer.make().render(Q.insert(dates, { day: date, time: date })).params)
    .toEqual(["2024-04-10", "2024-04-10T12:15:19.123"])
})
