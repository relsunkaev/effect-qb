import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Cast, Column, Fragment, Query as Q, Scalar, Table, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const t = Table.make("numbers", {
  n: Column.int(), label: Column.text(), ok: Column.boolean(),
  sqlNullable: Pg.Column.jsonb(Schema.Number).pipe(Column.nullable),
  doc: Pg.Column.jsonb(Schema.Struct({
    jsonNullable: Schema.NullOr(Schema.Number),
    info: Schema.Struct({ count: Schema.Number, code: Schema.NumberFromString })
  }))
})

test("native cast rules and stored JSONB tokens apply to both builders", () => {
  expect(() => Q.cast(true, Pg.Type.float8() as never)).toThrow("Unsupported cast")
  const flags = Q.column("flags", Pg.Type.array(Pg.Type.bool()))
  expect(() => Q.cast(flags, Pg.Type.array(Pg.Type.float8()) as never)).toThrow("Unsupported cast")
  expect(() => Q.cast(t.doc.jsonNullable, Pg.Type.float8() as never)).toThrow("JSONB")
  expect(Q.cast(t.sqlNullable, Pg.Type.float8())[Scalar.TypeId].nullability).toBe("maybe")
  expect(() => Q.cast(t.doc.info, Pg.Type.float8() as never)).toThrow("JSONB")
  expect(() => Cast.to(t.doc.info.code, Pg.Type.float8() as never)).toThrow("JSONB")
  expect(Q.cast(t.doc.info.count, Pg.Type.float8())[Scalar.TypeId].dialect).toBe("postgres")
  expect(Cast.to(1, Pg.Type.int4())[Scalar.TypeId].dialect).toBe("postgres")
})

test("descriptor dialects survive portable interpolation and nullable free columns", () => {
  const x = Q.column("x", Pg.Type.int4(), true)
  const value = Fragment.expression({
    dbType: Pg.Type.int4(), schema: Schema.Number, nullability: "never"
  })`${Q.literal(1)}`
  expect(x[Scalar.TypeId]).toMatchObject({ dialect: "postgres", nullability: "maybe" })
  expect(value[Scalar.TypeId].dialect).toBe("postgres")
  expect(Cast.to(value, Type.int())[Scalar.TypeId].dialect).toBe("postgres")
  const mysql = My.Renderer.make()
  for (const field of [x, value, Q.cast(1, Pg.Type.int4()), Cast.to(value, Type.int())]) {
    expect(() => mysql.render(Q.select({ field }) as never)).toThrow(Q.UnsupportedCapabilityError)
  }
  expect(() => Fragment.expression({
    dbType: My.Type.double(), schema: Schema.Number, nullability: "never"
  })`${x}`).toThrow("Cannot combine")
})

test("concat validates primitive inputs before reading expression metadata", () => {
  expect(() => Q.concat("a", 1 as never)).toThrow("string literal")
  expect(() => My.Function.concat("a", false as never)).toThrow("string literal")
  expect(Q.concat("a", t.label)[Scalar.TypeId].nullability).toBe("never")
})

test("CASE, MATCH and COALESCE validate result identity and explicit collations", () => {
  expect(() => Q.case().when(t.ok, t.n).else(t.ok as never)).toThrow("common SQL result type")
  expect(() => Q.match(t.n).when(1, t.n).else(t.label as never)).toThrow("common SQL result type")
  const ints = Q.column("i", Pg.Type.array(Pg.Type.int4()))
  const strings = Q.column("s", Pg.Type.array(Type.text()))
  expect(() => Q.coalesce(ints, null, strings as never)).toThrow("common SQL result type")
  const maybeNumber = Q.cast(null, Sq.Type.double())
  expect(() => Sq.Function.coalesce(maybeNumber, "a" as never)).toThrow("common SQL result type")
  expect(() => Sq.Function.coalesce(maybeNumber, true as never)).toThrow("common SQL result type")
  const a = Q.column("a", Pg.Type.enum("a.state"))
  const b = Q.column("b", Pg.Type.enum("b.state"))
  expect(() => Q.coalesce(a, b as never)).toThrow("common SQL result type")
  expect(() => Q.case().when(t.ok, Q.collate(t.label, "C"))
    .else(Q.collate(t.label, "POSIX") as never)).toThrow("collations")
  const result = Q.case().when(t.ok, t.n).else(0.5)
  expect(result[Scalar.TypeId].dbType.kind).toBe("real")
  expect(Q.coalesce(t.n, null, 0.5)[Scalar.TypeId].dbType.kind).toBe("real")
})

test("integer columns and fractions use the same promotion in either order", () => {
  for (const op of [Q.add, Q.subtract, Q.multiply]) {
    for (const value of [op(0.5, t.n), op(t.n, 0.5), op(t.n, Q.literal(0.5))]) {
      expect(value[Scalar.TypeId].dbType.kind).toBe("real")
      const rendered = Pg.Renderer.make().render(Q.select({ value }).pipe(Q.from(t)))
      expect(rendered.sql).toContain("cast($1 as float8)")
      expect(rendered.params).toEqual([0.5])
    }
    expect(op(1, t.n)[Scalar.TypeId].dbType.kind).toBe("int")
    expect(op(t.n, 2147483648)[Scalar.TypeId].dbType.kind).toBe("real")
  }
})

test("checked arithmetic rejects literal zero and integer loss without changing native behavior", () => {
  const zero: number = Number("0")
  const fraction: number = Number("0.5")
  const checked = { checked: true } as const
  expect(() => Pg.Function.divide(1, zero, checked)).toThrow("non-zero divisor")
  expect(() => My.Function.modulo(1, Q.literal(zero), checked)).toThrow("non-zero divisor")
  expect(() => Sq.Function.modulo(1, fraction, checked)).toThrow("non-zero divisor")
  expect(() => Cast.checked(fraction, Type.int())).toThrow("loses precision")
  expect(() => Cast.checked(Q.literal(Number("32768")), Pg.Type.int2())).toThrow("loses precision")
  expect(() => Cast.checked(Number("0.1"), Pg.Type.float4())).toThrow("loses precision")
  expect(() => Cast.checked(0.12345, Pg.Type.float4())).toThrow("loses precision")
  expect(Cast.checked(0.5, Pg.Type.float4())[Scalar.TypeId].dbType.kind).toBe("float4")
  expect(My.Function.divide(1, 0)[Scalar.TypeId].nullability).toBe("always")
  expect(Sq.Function.modulo(1, 0.5)[Scalar.TypeId].nullability).toBe("always")
  expect(Sq.Function.divide(1, 0.5)[Scalar.TypeId].nullability).toBe("never")
  expect(Pg.Function.divide(1, 0)[Scalar.TypeId].nullability).toBe("never")
})
