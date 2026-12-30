import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"

import { Column, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Geo from "effect-qb/postgres/postgis"
import * as Vector from "effect-qb/postgres/vector"

const number = (n: number): number => n
const text = (s: string): string => s

test("dynamic numeric inputs still respect PostgreSQL's chosen overload", () => {
  const rows = Table.make("rows", { count: Column.int() })
  expect(() => Pg.Function.percentileCont(number(1.01), rows.count)).toThrow(/fraction/)
  expect(() => Pg.Function.percentileCont(number(NaN), rows.count)).toThrow(/fraction/)
  expect(() => Pg.Function.round(rows.count, number(2147483648))).toThrow(/int4/)
  expect(() => Pg.Function.round(rows.count, number(-2147483649))).toThrow(/int4/)
  expect(() => Pg.Function.round(rows.count, number(1.5))).toThrow(/integer/)
  expect(() => Pg.Function.round(rows.count, number(-2147483648))).not.toThrow()
  expect(() => Vector.column(number(16001))).toThrow(/16000/)
  expect(() => Vector.column(number(16000))).not.toThrow()
  expect(() => Geo.geography.point(number(181), 0)).toThrow(/longitude/)
  expect(() => Geo.geography.point(0, number(-90.01))).toThrow(/latitude/)
  expect(() => Geo.geometry.point(500000, 4200000, 32633)).not.toThrow()
})

test("dynamic PostgreSQL names check UTF-8 bytes, grammar and escaped components", () => {
  const app = Pg.Schema.make("app")
  expect(() => Pg.Schema.make(text("x\0y"))).toThrow(/NUL/)
  expect(() => app.table(text("x".repeat(64)), { id: Column.int() })).toThrow(/63 bytes/)
  const fields = { ["🙂".repeat(16)]: Column.int() }
  expect(() => app.table("bad", fields)).toThrow(/63 bytes/)
  expect(() => app.withSchema(Table.make("bad", fields))).toThrow(/63 bytes/)
  expect(() => app.withSchema(Table.make("é".repeat(32), { id: Column.int() }))).toThrow(/63 bytes/)
  expect(() => Pg.Metadata.fromDiscoveredValues([Table.make("bad", fields)])).toThrow(/63 bytes/)
  expect(() => app.withCasing({ columns: () => "short" }).table("valid", fields)).not.toThrow()
  expect(() => Pg.enum(text("🙂".repeat(16)), ["ok"])).toThrow(/63 bytes/)
  expect(() => app.enum(text("x".repeat(63)), ["ok"])).not.toThrow()
  expect(() => Pg.Type.define({ name: text("a.b.c"), schema: Schema.String })).toThrow(/type name/)
  const name = '"a.""schema"."one.two"'
  expect(Pg.Type.define({ name: text(name), schema: Schema.String }).kind).toBe(name)
  const operands = { left: Type.int(), right: Type.int(), result: Type.int() }
  expect(() => Pg.Operator.binary({ ...operands, operator: text("=+") })).toThrow(/operator/)
  expect(() => Pg.Operator.binary({ ...operands, operator: text("@-") })).not.toThrow()
})

test("runtime enum and sequence validation includes dynamic, schema-scoped declarations", () => {
  const app = Pg.Schema.make("app")
  expect(() => app.enum("state", [text("a"), "b", text("a")])).toThrow(/Duplicate/)
  expect(() => Pg.enum("state", ["x", text("x")], "other")).toThrow(/Duplicate/)
  expect(app.enum("state", ["a", "b"]).type().kind).toBe("app.state")
  expect(Pg.enum("state", ["a", "b"], "other").type().kind).toBe("other.state")
  expect(() => app.sequence("n", { increment: number(0) })).toThrow(/increment/)
  expect(() => app.sequence("n", { increment: number(-2), start: number(0) })).toThrow(/start/)
  expect(() => app.sequence("n", { cache: number(0) })).toThrow(/cache/)
  expect(() => Pg.sequence("n", { dataType: "smallint", min: number(-32769) })).toThrow(/bounds/)
  expect(Pg.Metadata.toSequenceModel(app.sequence("n", { increment: -1, start: -2n })).start).toBe("-2")
})
