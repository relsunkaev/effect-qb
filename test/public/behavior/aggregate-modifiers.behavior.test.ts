import { expect, test } from "bun:test"
import { Aggregate, Column, Query as Q, Table, Type } from "effect-qb"
import * as Inspection from "effect-qb/inspection"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("events", { id: Column.int(), name: Column.text(), value: Column.bigint() })
const pg = Pg.Renderer.make()
const only = Aggregate.filter(Q.gt(items.id, 0))

test("modifiers render and bind in SQL order regardless of pipe order", () => {
  const sum = Pg.Function.sum(2).pipe(only, Aggregate.orderBy(Q.add(items.id, 1), "desc"), Aggregate.orderBy(items.name))
  const query = Q.select({ sum, p50: Pg.Function.percentileCont(0.5, items.id).pipe(only) }).pipe(Q.from(items))
  const { sql, params } = pg.render(query)
  expect(sql).toContain('sum(cast($1 as float8) order by')
  expect(sql).toContain('desc, "events"."name" asc) filter (where ("events"."id" > $3))')
  expect(sql).toContain('percentile_cont(cast($4 as float8)) within group (order by "events"."id" asc) filter')
  expect(params).toEqual([2, 1, 0, 0.5, 0])
  const analysis = Inspection.analyze(query)
  expect(analysis.requirements).toEqual(expect.arrayContaining(["orderedSet", "aggregateFilter", "aggregateOrder"]))
  expect(analysis.dependencies.map(entry => entry.column)).toContain("name")
})

test("SQL requirements and source references survive modifiers and subqueries", () => {
  const other = Table.alias(items, "other")
  const total = Q.count(items.id).pipe(Aggregate.orderBy(other.id), only)
  const partial = Q.select({ total }).pipe(Q.from(items))
  expect(() => pg.render(partial as never)).toThrow(/other/)
  const query = partial.pipe(Q.crossJoin(other))
  expect(Inspection.check(Inspection.analyze(query), { dialect: "sqlite", serverVersion: [3, 42] }))
    .toEqual([{ reason: "version", feature: "aggregateOrder", minimum: [3, 44] }])
  expect(Sq.Renderer.make().render(query).sql).toContain('order by "other"."id" asc')
  expect(() => My.Renderer.make().render(Q.select({ n: Q.scalar(query) }) as never)).toThrow(/aggregate/)
})

test("ordered DISTINCT preserves the native sort key or rejects a JSON conversion", () => {
  const key = Aggregate.orderBy(items.value)
  const base = Pg.Function.jsonbAgg(items.value)
  const a = key(base.pipe(Aggregate.distinct) as never)
  const b = Aggregate.distinct(base.pipe(key) as never)
  for (const n of [a, b]) {
    expect(() => pg.render(Q.select({ n }).pipe(Q.from(items)) as never)).toThrow(/converted JSON/)
  }
  const c = Pg.Function.jsonbAgg(items.id).pipe(Aggregate.distinct, Aggregate.orderBy(items.id))
  const sql = pg.render(Q.select({ c, ordered: base.pipe(key), first: c[0]! }).pipe(Q.from(items))).sql
  expect(sql).toContain('jsonb_agg(distinct "events"."id" order by "events"."id" asc)')
  expect(sql).toContain('jsonb_agg(("events"."value")::text order by "events"."value" asc)')
  expect(sql).toContain("->")
  expect(pg.render(Q.select({ base }).pipe(Q.from(items))).sql).not.toContain("distinct")
})

test("registered aggregates preserve identifiers, declared parameter casts and extension requirements", () => {
  const best = Pg.Function.defineAggregate({
    name: "max", schema: "example", parameters: [Type.text()], returns: Type.text(), extension: "reporting", readOnly: true
  })
  const star = Pg.Function.defineAggregate({ name: "count", parameters: [], returns: Pg.Type.int8(), readOnly: true })
  const query = Q.select({
    title: best("value").pipe(only, Aggregate.distinct),
    count: star().pipe(only)
  }).pipe(Q.from(items))
  const { sql, params } = pg.render(query)
  expect(sql).toContain('"example"."max"(distinct cast($1 as text)) filter')
  expect(sql).toContain('"count"(*) filter')
  expect(params).toEqual(["value", 0, 0])
  const over = Q.select({ n: Q.over(Q.count(items.id).pipe(only)) }).pipe(Q.from(items))
  expect(pg.render(over).sql).toContain('filter (where ("events"."id" > $1)) over ()')
  const invalid = Q.select({ n: Q.over(Q.count(items.id).pipe(only)), grouped: star() }).pipe(Q.from(items))
  expect(() => pg.render(invalid as never)).toThrow(/GROUP BY/)
  expect(Inspection.analyze(query).extensions).toContain("reporting")
  expect(() => Aggregate.distinct(star() as never)).toThrow(/only accept FILTER/)
})

test("runtime checks protect untyped callers from invalid aggregate syntax", () => {
  const count = Q.count(items.id)
  const distinct = count.pipe(Aggregate.distinct)
  expect(() => only(Pg.Function.upper(Q.max(items.name)) as never)).toThrow(/aggregate call/)
  const nested = Q.count(Pg.Function.jsonAgg(items.id))
  const sum = Pg.Function.sum(count)
  expect(() => pg.render(Q.select({ nested }).pipe(Q.from(items)) as never)).toThrow(/Nested aggregates/)
  expect(() => pg.render(Q.select({ sum }).pipe(Q.from(items)) as never)).toThrow(/Nested aggregates/)
  expect(pg.render(Q.select({ n: Q.over(sum) }).pipe(Q.from(items))).sql).toContain('sum(count("events"."id")) over ()')
  expect(() => Q.max(Q.over(count) as never)).toThrow(/window function/)
  expect(() => Aggregate.filter(Q.gt(count, 2) as never)).toThrow(/scalar Boolean/)
  expect(() => Aggregate.orderBy(items.id, "bogus" as never)).toThrow(/direction/)
  expect(() => Aggregate.orderBy(items.name)(distinct as never)).toThrow(/argument column/)
  expect(() => Aggregate.distinct(distinct as never)).toThrow(/Duplicate/)
  expect(() => only(only(count) as never)).toThrow(/Duplicate/)
  expect(() => only(My.Function.sum(items.id) as never)).toThrow(/dialect/)
  expect(() => Q.over(distinct as never)).toThrow(/OVER/)
  expect(() => Q.over(Pg.Function.percentileCont(0.2, items.id) as never)).toThrow(/OVER/)
  expect(() => Pg.Function.percentileCont(-1, items.id)).toThrow(/fraction/)
  expect(() => Pg.Function.percentileCont(NaN, items.id)).toThrow(/fraction/)
  expect(() => Pg.Function.percentileCont(0.5, items.name as never)).toThrow(/numeric/)
})
