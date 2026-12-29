import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Aggregate, Casing, Column, Fragment, Query as Q, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const t = Table.make("window_readings", { id: Column.int(), v: Column.int() })
const pg = Pg.Renderer.make()
const p50 = Pg.Function.percentileCont(0.5, t.v)
const total = Q.over(Pg.Function.sum(Q.count(t.v).pipe(Aggregate.distinct)))

test("OVER requires a direct call and leaves one grouping level for its inputs", () => {
  expect(() => Q.over(Q.coalesce(p50, 0) as never)).toThrow(/OVER/)
  expect(() => Q.over(Q.isNotNull(Q.max(t.v)) as never)).toThrow(/OVER/)
  const bad = Q.over(Q.count(Q.count(p50)))
  expect(() => pg.render(Q.select({ bad }).pipe(Q.from(t)) as never)).toThrow(/Nested aggregates/)
  expect(pg.render(Q.select({ total }).pipe(Q.from(t))).sql).toContain("sum(count(distinct")
})

test("a grouped window validates the selection, partition and filter against the group", () => {
  const filtered = Q.over(Q.count(1).pipe(Aggregate.filter(Q.gt(t.id, 0))))
  const partitioned = Q.over(Q.count(p50), { partitionBy: [t.id] })
  for (const query of [
    Q.select({ id: t.id, total }),
    Q.select({ id: t.id, any: Q.isNotNull(total) }),
    Q.select({ partitioned }),
    Q.select({ filtered, total })
  ]) {
    expect(() => pg.render(query.pipe(Q.from(t)) as never)).toThrow(/GROUP BY/)
  }
  expect(pg.render(Q.select({ id: t.id, filtered, total, partitioned }).pipe(Q.from(t), Q.groupBy(t.id))).sql)
    .toContain("group by")
})

test("DISTINCT requires sortable elements even through arrays and domains", () => {
  const data = Table.make("sort_inputs", {
    jsons: Column.json(Schema.String).pipe(Pg.Column.array()),
    domain: Pg.domain("plain_json", Column.json(Schema.String)).column(),
    box: Pg.Column.custom(Schema.Unknown, Pg.Type.box()),
    xid: Pg.Column.custom(Schema.Number, Pg.Type.xid())
  })
  for (const column of [data.jsons, data.domain, data.box, data.xid]) {
    expect(() => Aggregate.distinct(Q.count(column) as never)).toThrow(/DISTINCT/)
  }
  const countXid = Pg.Function.defineAggregate({ name: "count", parameters: [Pg.Type.xid()], returns: Pg.Type.int8() })
  for (const value of [null, 42, Q.literal(null)]) {
    expect(() => Aggregate.distinct(countXid(value) as never)).toThrow(/DISTINCT/)
  }
})

test("scalar routines and SQL fragments preserve ungrouped references", () => {
  const plus = Pg.Function.define({ name: "int4pl", parameters: [Type.int(), Type.int()], returns: Type.int() })
  const custom = Q.over(Q.count(plus(Q.max(t.v), t.id)))
  expect(() => pg.render(Q.select({ custom }).pipe(Q.from(t)) as never)).toThrow(/GROUP BY/)
  const sql = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "maybe" })
  const n = sql`${Q.max(t.v)} + ${t.id}`
  expect(() => pg.render(Q.select({ n }).pipe(Q.from(t)) as never)).toThrow(/GROUP BY/)
  const explicit = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "maybe", kind: "aggregate" })
  expect(pg.render(Q.select({ n: explicit`max(${t.v})` }).pipe(Q.from(t))).sql).toContain("max(")
  expect(() => Q.over(explicit`max(${t.v}) + 1` as never)).toThrow(/OVER/)
})

test("window functions reject nested window inputs, ordering and partitioning", () => {
  const spec = { orderBy: [{ value: t.id }] } as const
  const inner = Q.over(Q.count(t.v))
  expect(() => Pg.Function.firstValue(inner as never, spec)).toThrow(/nested/)
  expect(() => Q.lag(inner as never, { spec })).toThrow(/nested/)
  expect(() => Q.rank({ orderBy: [{ value: inner as never }] })).toThrow(/nested/)
  expect(() => Pg.Function.lastValue(t.v, { orderBy: [{ value: inner as never }] })).toThrow(/nested/)
  expect(() => Q.firstValue(t.v, { ...spec, partitionBy: [inner as never] })).toThrow(/nested/)
})

test("DISTINCT ordering requires the argument's schema even for matching table names", () => {
  const other = Pg.Schema.make("other").table("window_readings", { id: Column.int() })
  const count = Q.count(t.id)
  const order = Aggregate.orderBy(other.id)
  expect(() => order(count.pipe(Aggregate.distinct) as never)).toThrow(/argument column/)
  expect(() => Aggregate.distinct(count.pipe(order) as never)).toThrow(/argument column/)
  expect(() => count.pipe(Aggregate.orderBy(t.id), Aggregate.distinct)).not.toThrow()
})

test("literal-only wrappers cannot hide nested aggregates beneath a window", () => {
  const n = Q.over(Q.count(Q.isNotNull(Q.count(Q.count(Q.literal(1))))))
  expect(() => pg.render(Q.select({ n }) as never)).toThrow(/Nested aggregates/)
})

test("aggregate ownership follows the innermost referenced scope", () => {
  const sibling = Table.alias(t, "sibling")
  const n = Q.count(t.v).pipe(Aggregate.distinct)
  const outer = Q.scalar(Q.select({ n }))
  const withFrom = Q.scalar(Q.select({ n }).pipe(Q.from(sibling), Q.limit(1)))
  const windowed = Q.over(Q.count(outer))
  for (const nested of [outer, withFrom, windowed]) {
    expect(() => pg.render(Q.select({ id: t.id, nested }).pipe(Q.from(t)) as never)).toThrow(/GROUP BY/)
  }
  const local = Q.scalar(Q.select({ n }).pipe(Q.from(t)))
  const filtered = Q.scalar(Q.select({ n: Q.count(t.v).pipe(Aggregate.filter(Q.gt(sibling.id, 0))) }).pipe(Q.from(sibling)))
  expect(pg.render(Q.select({ id: t.id, local, filtered }).pipe(Q.from(t))).sql).not.toContain("group by")
  expect(() => pg.render(Q.select({ id: t.id, filtered }).pipe(Q.from(t), Q.groupBy(t.id)) as never)).toThrow(/GROUP BY/)
  expect(pg.render(Q.select({ id: t.id, outer, windowed }).pipe(Q.from(t), Q.groupBy(t.id))).sql).toContain("group by")
})

test("a subquery cannot hide an outer aggregate in an earlier clause or another aggregate", () => {
  const sibling = Table.alias(t, "sibling")
  const outer = Q.scalar(Q.select({ n: Q.count(t.v).pipe(Aggregate.distinct) }))
  const present = Q.isNotNull(outer)
  const filter = Aggregate.filter(present)
  const rows = Q.select({ id: t.id }).pipe(Q.from(t))
  for (const clause of [Q.where(present), Q.innerJoin(sibling, present), Q.groupBy(outer)]) {
    expect(() => pg.render(clause(rows as never) as never)).toThrow(/Aggregates are not allowed/)
  }
  for (const n of [Q.count(outer), Q.count(t.id).pipe(filter), Q.count(t.id).pipe(Aggregate.orderBy(outer))]) {
    expect(() => pg.render(Q.select({ n }).pipe(Q.from(t)) as never)).toThrow(/Nested aggregates/)
  }
  const n = Q.over(Q.count(t.id).pipe(filter))
  expect(() => pg.render(Q.select({ n }).pipe(Q.from(t), Q.groupBy(t.id)) as never)).toThrow(/FILTER/)
  const explicit = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "maybe", kind: "aggregate" })
  const fragment = Q.scalar(Q.select({ n: explicit`max(${t.v})` }))
  const sorted = Q.over(Q.count(t.v), { orderBy: [{ value: outer }] })
  const partitioned = Q.over(Q.count(t.v), { partitionBy: [outer] })
  for (const value of [sorted, partitioned, fragment, n]) {
    expect(() => pg.render(Q.select({ id: t.id, value }).pipe(Q.from(t)) as never)).toThrow(/GROUP BY/)
  }
})

test("JSON builders preserve the grouping requirements of all arguments", () => {
  const docs = Table.make("mixed_docs", { id: Column.int(), value: Pg.Column.jsonb(Schema.String) })
  const ids = Pg.Function.jsonbAgg(docs.id)
  const object = Pg.Jsonb.buildObject({ ids, value: docs.value })
  const array = Pg.Jsonb.buildArray(ids, docs.value)
  for (const value of [object, array]) {
    expect(() => pg.render(Q.select({ id: docs.id, value }).pipe(Q.from(docs)) as never)).toThrow(/GROUP BY/)
  }
  const grouped = Q.select({ id: docs.id, object, array }).pipe(Q.from(docs), Q.groupBy(docs.id, docs.value))
  expect(pg.render(grouped).sql).toContain("group by")
})

test("aggregate ownership follows both sides of subquery comparisons and child clauses", () => {
  const s = Table.alias(t, "s")
  const max = Q.max(t.v).pipe(Aggregate.distinct)
  const hidden = Q.scalar(Q.select({ n: max }))
  const vals = Q.select({ v: s.v }).pipe(Q.from(s))
  const filter = Aggregate.filter(Q.gt(hidden, 0))
  const fallback = Q.select({ n: Q.coalesce(hidden, t.v) }).pipe(Q.from(t), Q.groupBy(t.id))
  expect(() => pg.render(fallback as never)).toThrow(/GROUP BY/)
  for (const n of [
    Q.inSubquery(max, vals), Q.inSubquery(hidden, vals), Q.compareAny(hidden, vals, "eq"), Q.compareAll(hidden, vals, "gt"),
    Q.exists(vals.pipe(Q.where(Q.gt(s.id, hidden)))),
    Q.scalar(Q.select({ n: Q.count(s.v).pipe(filter) }).pipe(Q.from(s))),
    Q.scalar(Q.select({ n: Q.count(s.v).pipe(Aggregate.orderBy(hidden)) }).pipe(Q.from(s)))
  ]) {
    expect(() => pg.render(Q.select({ id: t.id, n }).pipe(Q.from(t)) as never)).toThrow(/GROUP BY/)
  }
  for (const input of [max, hidden]) {
    const n = Q.scalar(Q.select({ n: Q.count(input) }))
    expect(() => pg.render(Q.select({ n }).pipe(Q.from(t), Q.groupBy(t.id)) as never)).toThrow(/Nested aggregates/)
    const rows = Q.select({ id: t.id }).pipe(Q.from(t))
    expect(() => pg.render(rows.pipe(Q.limit(input as never)) as never)).toThrow(/LIMIT/)
    expect(() => pg.render(rows.pipe(Q.offset(input as never)) as never)).toThrow(/OFFSET/)
  }
})

test("a LATERAL body cannot aggregate the SELECT that supplies it", () => {
  const s = Table.alias(t, "s")
  const max = Q.max(t.v).pipe(Aggregate.distinct)
  const hidden = Q.scalar(Q.select({ max }))
  for (const value of [max, hidden]) {
    const body = Q.select({ id: s.id, value }).pipe(Q.from(s))
    const source = Q.lateral(body as never, "invalid_lateral")
    const query = Q.select({ id: t.id }).pipe(Q.from(t), Q.crossJoin(source))
    expect(() => pg.render(query as never)).toThrow(/LATERAL/)
  }
})

test("only aggregate inputs owned by the same SELECT constitute nesting", () => {
  const s = Table.alias(t, "s")
  const max = Q.max(t.v).pipe(Aggregate.distinct)
  const child = Q.select({ v: Q.max(Q.coalesce(s.v, max)) }).pipe(Q.from(s), Q.where(Q.eq(s.id, t.id)))
  const query = Q.select({ id: t.id, n: Q.scalar(child) }).pipe(Q.from(t))
  expect(pg.render(query.pipe(Q.groupBy(t.id))).sql).toContain("max(coalesce(")
  expect(() => pg.render(query as never)).toThrow(/GROUP BY/)
  const same = Q.select({ v: Q.max(Q.coalesce(t.v, max)) }).pipe(Q.from(t))
  expect(() => pg.render(same as never)).toThrow(/Nested aggregates/)
  expect(() => Q.max(Q.over(Q.max(t.v)) as never)).toThrow(/window/)
})

test("table functions reject aggregate arguments owned by the surrounding SELECT", () => {
  const s = Table.alias(t, "s")
  const parent = Q.scalar(Q.select({ max: Q.max(t.v).pipe(Aggregate.distinct) }))
  const local = Q.scalar(Q.select({ max: Q.max(s.v).pipe(Aggregate.distinct) }).pipe(Q.from(s)))
  const series = Pg.Query.generateSeries(1, Q.coalesce(parent, 0))
  const invalid = Q.select({ id: t.id, n: series.value }).pipe(Q.from(t), Q.crossJoin(series))
  expect(() => pg.render(invalid as never)).toThrow(/table function/)
  const valid = Pg.Query.generateSeries(1, Q.coalesce(local, 0))
  expect(pg.render(Q.select({ id: t.id, n: valid.value }).pipe(Q.from(t), Q.crossJoin(valid))).sql).toContain("generate_series(")
})

test("DISTINCT validates the physical source of an ORDER BY key before reusing the argument", () => {
  const fields = { amount: Column.int() }
  const source = Casing.make("snake_case").table("LineItems", fields)
  const other = Table.make("LineItems", fields)
  const ordered = Pg.Function.arrayAgg(source.amount).pipe(Aggregate.distinct, Aggregate.orderBy(other.amount))
  const query = Q.select({ ordered }).pipe(Q.from(source))
  expect(() => pg.render(query)).toThrow(/does not belong/)
  expect(pg.pipe(Casing.withCasing("snake_case")).render(query).sql)
    .toContain('array_agg(distinct "line_items"."amount" order by "line_items"."amount" asc)')
})

test("literal-only aggregate arguments still nest inside a correlated aggregate", () => {
  const s = Table.alias(t, "s")
  const one = Q.max(Q.literal(1)).pipe(Aggregate.distinct)
  const direct = Q.max(Q.coalesce(t.v, one))
  const child = Q.scalar(Q.select({ n: direct }).pipe(Q.from(s)))
  expect(() => pg.render(Q.select({ child }).pipe(Q.from(t)) as never)).toThrow(/Nested aggregates/)
  const isolated = Q.max(Q.coalesce(t.v, Q.scalar(Q.select({ one }))))
  expect(pg.render(Q.select({ isolated }).pipe(Q.from(t))).sql).toContain("(select max(distinct")
})

test("the position of a reused expression determines whether it is a window call", () => {
  const max = Q.max(t.v)
  for (const spec of [{ partitionBy: [max] }, { orderBy: [{ value: max }] }]) {
    const child = Q.scalar(Q.select({ n: Q.over(max, spec as never) }))
    const query = Q.select({ id: t.id, child }).pipe(Q.from(t))
    expect(() => pg.render(query as never)).toThrow(/GROUP BY/)
    expect(pg.render(query.pipe(Q.groupBy(t.id, t.v)) as never).sql).toContain("group by")
  }
})
