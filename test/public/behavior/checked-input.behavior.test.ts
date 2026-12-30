import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Query, Statement, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const number = (v: number) => v
const text = (v: string) => v

test("dynamic values run the codec and exact numeric checks", () => {
  expect(Column.checkValue(Column.int(), number(3)).valueOf()).toBe(3)
  expect(() => Column.checkValue(Column.int(), number(1.5))).toThrow()
  expect(() => Column.checkValue(Pg.Column.int2(), number(-32769))).toThrow("does not fit")
  expect(() => Column.checkValue(Column.uuid(), text("bad"))).toThrow()
  expect(() => Column.checkValue(Column.date(), text("2025-02-29"))).toThrow()
  expect(() => Column.checkValue(Column.varchar(3), text("too long"))).toThrow()
  const amount = Column.number({ precision: 4, scale: 2 })
  expect(Column.checkValue(amount, text("99.99")).valueOf()).toBe("99.99")
  expect(() => Column.checkValue(amount, text("100"))).toThrow("does not fit")
  expect(() => Column.checkValue(amount, text("0.001"))).toThrow("does not fit")
  const hundreds = Column.number({ precision: 2, scale: -2 })
  expect(Column.checkValue(hundreds, text("9900")).valueOf()).toBe("9900")
  expect(() => Column.checkValue(hundreds, text("9901"))).toThrow("does not fit")
  expect(() => Column.checkValue(hundreds, text("10000"))).toThrow("does not fit")
  const tiny = Column.number({ precision: 2, scale: 4 })
  expect(Column.checkValue(tiny, text("0.0099")).valueOf()).toBe("0.0099")
  expect(() => Column.checkValue(tiny, text("0.099"))).toThrow("does not fit")
  const positive = Column.custom(Schema.Int.check(Schema.isGreaterThan(0)), Type.int())
  expect(() => Column.checkValue(positive, number(-3))).toThrow()
  expect(Column.checkValue(positive, number(1)).valueOf()).toBe(1)
})

test("strict input bounds survive binding, later modifiers, and writes", () => {
  const values = Table.make("input_rows", {
    rank: Pg.Column.int2().pipe(Column.strictInput, Column.nullable),
    cost: Column.number({ precision: 4, scale: 2 }).pipe(Column.strictInput)
  })
  const statement = Statement.make({ n: values.rank }, ({ n }) => Query.select({ n }))
  const compiled = Pg.Compiler.compile(statement)
  expect(() => compiled.bind({ n: number(32768) })).toThrow()
  expect(() => compiled.bind({ n: null })).not.toThrow()
  expect(() => Pg.Renderer.make().render(Query.update(values, { rank: number(-32769) }))).toThrow()
  const invalid = Column.checkValue(Column.number(), text("123.4"))
  expect(() => Pg.Renderer.make().render(Query.update(values, { cost: invalid }))).toThrow()
})
