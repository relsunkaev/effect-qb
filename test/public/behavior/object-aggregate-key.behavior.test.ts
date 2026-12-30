import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { Aggregate, Column, Query as Q, Table } from "#standard"
import * as Pg from "#postgres"
import { unsafeNever } from "../../helpers/unsafe.ts"

const pg = Pg.Renderer.make()
const a = Table.make("aggregate_left", { id: Column.int(), label: Column.text() })
const b = Table.make("aggregate_right", { id: Column.int(), label: Column.text() })
const match = Q.eq(a.id, b.id)
const present = Q.isNotNull(b.id)
const byB = Pg.Function.jsonObjectAgg(b.id, a.label)
const byA = Pg.Function.jsonbObjectAgg(a.id, b.label)
const from = Q.from(a)
const join = Q.leftJoin(b, match)
const left = Q.select({ values: byB }).pipe(from, join)

test("object aggregate keys use the join that can null-extend their source", () => {
  const invalid = [
    left,
    Q.select({ values: byB }).pipe(from, Q.leftJoin(b, Q.and(match, Q.eq(a.id, 3)))),
    Q.select({ values: byA }).pipe(from, Q.rightJoin(b, match)),
    Q.select({ a: byA, b: byB }).pipe(from, Q.fullJoin(b, match), Q.where(present)),
    left.pipe(Q.where(Q.or(present, Q.eq(a.id, 1)))),
    Q.select({ nested: Pg.Jsonb.buildObject({ byB }) }).pipe(from, join),
    Q.select({ values: Q.over(byB) }).pipe(from, join),
    Q.select({ values: byB.pipe(Aggregate.filter(Q.isNull(b.id))) }).pipe(from, join),
    Q.select({ n: Q.count(a.id) }).pipe(from, join, Q.having(Q.isNotNull(byB))),
    Q.select({ n: Q.count(a.id) }).pipe(from, join, Q.orderBy(Pg.Function.jsonbObjectAgg(b.id, a.label)))
  ]
  for (const plan of invalid) {
    expect(() => pg.render(unsafeNever(plan))).toThrow("requires a non-null key after joins")
  }
  expect(() => Pg.Compiler.compile(unsafeNever(left))).toThrow("json_object_agg")
  const db = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    throw new Error("must not execute SQL")
  }) })
  expect(Effect.runSync(Effect.flip(db.execute(unsafeNever(left))))._tag).toBe("QueryRenderError")
})

test("WHERE and FILTER provide separate evidence for each aggregate", () => {
  const filter = Aggregate.filter(present)
  expect(pg.render(left.pipe(Q.where(Q.isNotNull(b.label)))).sql).toContain("is not null")
  expect(pg.render(left.pipe(Q.where(false))).sql).toContain("where")
  expect(pg.render(Q.select({ values: byA }).pipe(from, join)).sql).toContain("jsonb_object_agg")
  const empty = Q.select({ values: byB.pipe(Aggregate.filter(Q.literal(false))) }).pipe(from, join)
  expect(pg.render(empty).sql).toContain("filter (where false)")
  const safe = byB.pipe(filter)
  const filtered = Q.select({ values: safe }).pipe(from, join)
  expect(pg.render(filtered).sql).toContain("filter (where")
  expect(pg.render(Q.select({ values: Q.over(safe) }).pipe(from, join)).sql).toContain("filter (where")
  const sibling = Q.select({ a: safe, b: byB }).pipe(from, join)
  expect(() => pg.render(unsafeNever(sibling))).toThrow("non-null key")
  const fallback = Pg.Function.jsonObjectAgg(Q.coalesce(b.id, Q.literal(0)), b.label)
  expect(pg.render(Q.select({ values: fallback }).pipe(from, join)).sql).toContain("coalesce")
})

test("borrowed aggregate keys respect local sources and alias shadowing", () => {
  const outer = Q.select({ value: Q.scalar(Q.select({ value: byB })) }).pipe(from, join)
  expect(() => pg.render(unsafeNever(outer))).toThrow("non-null key")
  expect(pg.render(outer.pipe(Q.where(present))).sql).toContain("is not null")
  const local = Table.alias(a, "local")
  const mixed = Q.select({ value: Pg.Function.jsonbObjectAgg(b.id, local.label) }).pipe(Q.from(local))
  const invalid = Q.select({ value: Q.scalar(mixed) }).pipe(from, join)
  expect(() => pg.render(unsafeNever(invalid))).toThrow("non-null key")
  const protectedKey = Q.select({ value: Q.scalar(mixed.pipe(Q.where(present))) }).pipe(from, join)
  expect(pg.render(protectedKey).sql).toContain("is not null")
  const inner = Q.select({ value: Pg.Function.jsonbObjectAgg(b.id, b.label) }).pipe(Q.from(b))
  expect(pg.render(Q.select({ value: Q.scalar(inner) }).pipe(from, join)).sql).toContain("jsonb_object_agg")
})
