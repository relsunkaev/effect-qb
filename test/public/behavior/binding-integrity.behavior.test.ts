import { expect, test } from "bun:test"
import { Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import * as Schema from "effect/Schema"

const a = Table.make("a", { id: Column.int(), x: Column.text() })
const t = Table.make("t", { id: Column.int() })
const q = Q.select({ id: a.id }).pipe(Q.from(a))

for (const renderer of [Pg.Renderer.make(), My.Renderer.make(), Sq.Renderer.make()]) {
  test(`${renderer.dialect} validates the referenced field before decoding rows`, () => {
    const subset = Table.make("a", { id: Column.int() })
    const wrong = Table.make("a", { id: Column.real() })
    const nullable = Table.make("a", { id: Column.int().pipe(Column.nullable) })
    const decoded = Table.make("a", { x: Column.text().pipe(Column.schema(Schema.NumberFromString)) })
    const render = (plan: any) => renderer.render(plan)
    expect(render(Q.select({ id: subset.id }).pipe(Q.from(a))).sql).toContain("select")
    const supply = (field: any) => Q.select({ x: field }).pipe(Q.from(a))
    for (const field of [wrong.id, nullable.id, decoded.x]) {
      expect(() => render(supply(field))).toThrow("does not belong")
    }
    expect(() => render(Q.select({ id: t.id }).pipe(Q.from(t),
      Q.innerJoin(a, Q.eq(wrong.id, t.id))))).toThrow("does not belong")
    const alias = Table.alias(a, "other")
    expect(() => render(Q.select({ id: Table.alias(wrong, "other").id }).pipe(Q.from(alias)))).toThrow("does not belong")
  })
}

test("separately constructed projections with matching names retain their own fields", () => {
  const pg = Pg.Renderer.make()
  for (const make of [() => q.pipe(Q.as("tmp")), () => q.pipe(Q.with("tmp")), () => Pg.View.make("tmp", q)]) {
    const source = make()
    expect(pg.render(Q.select({ id: source.id }).pipe(Q.from(source))).sql).toContain("select")
    expect(() => pg.render(Q.select({ id: make().id }).pipe(Q.from(source)))).toThrow("does not belong")
  }
})

test("only joins that evaluate the right source per left row may depend on it", () => {
  const pg = Pg.Renderer.make()
  for (const source of [Q.select({ id: a.id }).pipe(Q.lateral("corr")), Pg.Query.generateSeries(a.id, 10)]) {
    expect(pg.render(q.pipe(Q.leftJoin(source, true))).sql).toContain("left join")
    expect(() => q.pipe(Q.rightJoin(source, true))).toThrow("cannot depend")
    expect(() => q.pipe(Q.fullJoin(source, true))).toThrow("cannot depend")
  }
  const independent = Q.select({ id: Q.literal(1) }).pipe(Q.lateral("free"))
  expect(pg.render(q.pipe(Q.rightJoin(independent, true))).sql).toContain("right join")
})
