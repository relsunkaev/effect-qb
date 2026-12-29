import * as Schema from "effect/Schema"
import { Aggregate, Column, Fragment, Query as Q, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const t = Table.make("window_readings", {
  id: Column.int(),
  v: Column.int(),
  created: Column.timestamp(),
  jsons: Column.json(Schema.String).pipe(Pg.Column.array()),
  domain: Pg.domain("plain_json", Column.json(Schema.String)).column(),
  numbers: Pg.domain("reading", Column.int()).column().pipe(Pg.Column.array()),
  ints: Column.int().pipe(Pg.Column.array()),
  box: Pg.Column.custom(Schema.Unknown, Pg.Type.box()),
  xid: Pg.Column.custom(Schema.Number, Pg.Type.xid())
})
const pg = Pg.Renderer.make()
const p50 = Pg.Function.percentileCont(0.5, t.v)
const total = Q.over(Pg.Function.sum(Q.count(t.v).pipe(Aggregate.distinct)))
pg.render(Q.select({ total }).pipe(Q.from(t)))
pg.render(Q.select({ id: t.id, total }).pipe(Q.from(t), Q.groupBy(t.id)))
pg.render(Q.select({ id: t.id, n: Q.over(Q.count(t.v)) }).pipe(Q.from(t)))
pg.render(Q.select({ n: Q.count(t.ints).pipe(Aggregate.distinct) }).pipe(Q.from(t)))
pg.render(Q.select({ n: Q.count(t.numbers).pipe(Aggregate.distinct) }).pipe(Q.from(t)))
pg.render(Q.select({ times: Pg.Function.jsonbAgg(t.created).pipe(Aggregate.distinct, Aggregate.orderBy(t.created)) }).pipe(Q.from(t)))
// @ts-expect-error OVER requires a direct aggregate call
Q.over(Q.coalesce(p50, 0))
// @ts-expect-error ordinary aggregates cannot be wrapped before OVER either
Q.over(Q.isNotNull(Q.max(t.v)))
// @ts-expect-error the count below the window groups the query
pg.render(Q.select({ id: t.id, total }).pipe(Q.from(t)))
// @ts-expect-error scalar wrappers over windows retain their grouping requirements
pg.render(Q.select({ id: t.id, any: Q.isNotNull(total) }).pipe(Q.from(t)))
// @ts-expect-error partition columns still need to be grouped
pg.render(Q.select({ total: Q.over(Q.count(p50), { partitionBy: [t.id] }) }).pipe(Q.from(t)))
// @ts-expect-error window sort keys must be grouped too
pg.render(Q.select({ total: Q.over(Q.count(p50), { orderBy: [{ value: t.id }] }) }).pipe(Q.from(t)))
// @ts-expect-error an outer window's filter runs after grouping
pg.render(Q.select({ total, n: Q.over(Q.count(1).pipe(Aggregate.filter(Q.gt(t.id, 0)))) }).pipe(Q.from(t)))
// @ts-expect-error a window allows one aggregate level beneath it
pg.render(Q.select({ n: Q.over(Q.count(Q.count(p50))) }).pipe(Q.from(t)))
// @ts-expect-error array elements must support DISTINCT
Q.count(t.jsons).pipe(Aggregate.distinct)
// @ts-expect-error a domain must have a sortable underlying type
Q.count(t.domain).pipe(Aggregate.distinct)
// @ts-expect-error no default equality operator
Q.count(t.box).pipe(Aggregate.distinct)
// @ts-expect-error xid has equality but cannot be sorted for aggregate DISTINCT
Q.count(t.xid).pipe(Aggregate.distinct)

const plus = Pg.Function.define({ name: "int4pl", parameters: [Type.int(), Type.int()], returns: Type.int(), readOnly: true })
const custom = Q.over(Q.count(plus(Q.max(t.v), t.id)))
// @ts-expect-error a scalar function wrapping an aggregate does not group its other operands
pg.render(Q.select({ custom }).pipe(Q.from(t)))
pg.render(Q.select({ custom }).pipe(Q.from(t), Q.groupBy(t.id)))
const sql = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "maybe" })
// @ts-expect-error a scalar fragment wrapping an aggregate still requires grouped operands
pg.render(Q.select({ n: sql`${Q.max(t.v)} + ${t.id}` }).pipe(Q.from(t)))
const explicit = Fragment.expression({ dbType: Type.int(), schema: Schema.Number, nullability: "maybe", kind: "aggregate" })
pg.render(Q.select({ n: explicit`max(${t.v})` }).pipe(Q.from(t)))
// @ts-expect-error opaque aggregate fragments have no callable signature for OVER
Q.over(explicit`max(${t.v}) + 1`)

const spec = { orderBy: [{ value: t.id }] } as const
const inner = Q.over(Q.count(t.v))
// @ts-expect-error window results must cross a query boundary before being windowed again
Pg.Function.firstValue(inner, spec)
// @ts-expect-error lag and lead reject window inputs too
Q.lag(inner, { spec })
// @ts-expect-error nested windows cannot occur in the window ordering
Pg.Function.lastValue(t.v, { orderBy: [{ value: inner }] })
// @ts-expect-error nested windows cannot occur in the window partition
Q.firstValue(t.v, { ...spec, partitionBy: [inner] })
pg.render(Q.select({ n: Pg.Function.firstValue(Q.max(t.v), spec) }).pipe(Q.from(t), Q.groupBy(t.id)))

const countXid = Pg.Function.defineAggregate({ name: "count", parameters: [Pg.Type.xid()], returns: Pg.Type.int8() })
// @ts-expect-error a bound literal is cast to the declared xid parameter
countXid(42).pipe(Aggregate.distinct)
// @ts-expect-error null is also cast to the declared xid parameter
countXid(null).pipe(Aggregate.distinct)
// @ts-expect-error an explicit SQL NULL also receives the declared parameter cast
countXid(Q.literal(null)).pipe(Aggregate.distinct)
