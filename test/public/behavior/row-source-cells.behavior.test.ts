import { expect, test } from "bun:test"
import { Column, Query as Q, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { unsafeAny } from "../../helpers/unsafe.ts"

test("dynamic source inputs reject non-scalar cells and incompatible columns at construction", () => {
  const docs = Table.make("docs", { id: Column.int() })
  const values = unsafeAny(Q.values)
  const unnest = unsafeAny(Q.unnest)
  for (const cell of [Q.count(1), Q.rowNumber({ orderBy: [{ value: Q.literal(1) }] }), docs.id]) {
    expect(() => values([{ x: cell }])).toThrow("standalone scalar")
    expect(() => unnest({ x: [null, cell] }, "u")).toThrow("standalone scalar")
  }
  expect(() => values([{ x: 1 }, { x: true }])).toThrow("common SQL result type")
  expect(() => unnest({ x: [true, null, 1] }, "u")).toThrow("common SQL result type")
  expect(() => values([{ x: Q.collate("one", "C") }, { x: Q.collate("two", "POSIX") }])).toThrow("collations")
  const subquery = Q.scalar(Q.select({ n: Q.count(1) }))
  expect(() => Q.values([{ x: subquery }])).not.toThrow()
  expect(() => Q.unnest({ x: [subquery] }, "u")).not.toThrow()
})

test("row source promotion preserves the cell and parameter order", () => {
  const integer = Q.cast(1, Pg.Type.int4())
  const floating = Q.cast(2.5, Pg.Type.float8())
  const rows = Q.values([{ x: integer }, { x: floating }]).pipe(Q.as("v"))
  const columns = Q.unnest({ x: [integer, floating] }, "u")
  const typed = Q.values([{ x: floating }, { x: Q.cast(null, Pg.Type.float8()) }]).pipe(Q.as("typed"))
  expect(typed.x[Scalar.TypeId].nullability).toBe("maybe")
  const pg = Pg.Renderer.make()
  expect(rows.x[Scalar.TypeId].dbType.kind).toBe("float8")
  expect(columns.x[Scalar.TypeId].dbType.kind).toBe("float8")
  expect(pg.render(Q.select({ x: rows.x }).pipe(Q.from(rows))).params).toEqual([1, 2.5])
  expect(pg.render(Q.select({ x: columns.x }).pipe(Q.from(columns))).params).toEqual([1, 2.5])
})

test("dynamic numeric and lifted zero series steps are rejected before rendering", () => {
  for (const step of [0, -0]) {
    expect(() => Pg.Query.generateSeries(1, 3, step)).toThrow("step cannot be zero")
    expect(() => Pg.Query.generateSeries(1, 3, Q.literal(step))).toThrow("step cannot be zero")
  }
})
