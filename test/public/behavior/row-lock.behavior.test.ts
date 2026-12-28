import { expect, test } from "bun:test"
import { Column, Query as Q, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"

const a = Table.make("a", { id: Column.int() })
const b = Table.alias(a, "b")
const q = Q.select({ id: a.id }).pipe(Q.from(a))
const lock = Q.lock("share")
const join = Q.eq(a.id, b.id)
const pg = Pg.Renderer.make()

test("PostgreSQL forbids row locks on non-lockable SELECTs and direct set operands", () => {
  const restricted = [
    q.pipe(Q.distinct(), lock),
    q.pipe(lock, Q.groupBy(a.id)),
    Q.select({ total: Q.count(a.id) }).pipe(Q.from(a), lock),
    Q.select({ value: Q.rowNumber({ orderBy: [{ value: a.id }] }) }).pipe(Q.from(a), lock),
    Q.select({ flag: Q.literal(true) }).pipe(Q.having(true), lock),
    q.pipe(Q.leftJoin(b, join), lock),
    q.pipe(lock, Q.rightJoin(b, join)),
    Q.unionAll(q, q.pipe(lock)),
    Q.intersect(q.pipe(lock), q)
  ]
  for (const plan of restricted) {
    expect(Q.analyze(plan).dialects).toEqual(["mysql"])
    expect(() => pg.render(plan as never)).toThrow(Q.UnsupportedCapabilityError)
    expect(My.Renderer.make().render(plan as never).sql).toContain("for share")
  }
  const pgOnly = q.pipe(Pg.Query.distinctOn(a.id), lock)
  expect(Q.analyze(pgOnly).dialects).toEqual([])
  expect(() => pg.render(pgOnly as never)).toThrow(Q.UnsupportedCapabilityError)
})

test("PostgreSQL locks reach derived sources but stop at CTEs and predicate subqueries", () => {
  const grouped = q.pipe(Q.groupBy(a.id))
  const derived = grouped.pipe(Q.as("derived"))
  const lateral = grouped.pipe(Q.lateral("lat"))
  const cte = grouped.pipe(Q.with("cte"))
  const viaDerived = Q.select({ id: derived.id }).pipe(Q.from(derived), lock)
  const viaLateral = q.pipe(Q.crossJoin(lateral), lock)
  expect(() => pg.render(viaDerived as never)).toThrow(Q.UnsupportedCapabilityError)
  expect(() => pg.render(viaLateral as never)).toThrow(Q.UnsupportedCapabilityError)
  const inner = q.pipe(Q.innerJoin(b, join), lock)
  const filtered = q.pipe(Q.where(Q.exists(inner)))
  for (const plan of [
    Q.select({ id: cte.id }).pipe(Q.from(cte), lock),
    q.pipe(Q.where(Q.exists(grouped)), lock),
    filtered.pipe(Q.distinct()),
    Q.unionAll(filtered, q)
  ]) {
    expect(Q.analyze(plan).dialects).toContain("postgres")
    expect(pg.render(plan).sql).toContain("for share")
  }
})
