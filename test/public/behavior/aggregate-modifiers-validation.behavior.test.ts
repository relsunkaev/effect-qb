import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Aggregate, Column, Fragment, Query as Q, Table, Type } from "effect-qb"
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
