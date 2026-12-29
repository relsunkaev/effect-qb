import * as Schema from "effect/Schema"
import { Aggregate, Column, Fragment, Json, Query as Q, Table, Type } from "effect-qb"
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

const otherSchema = Pg.Schema.make("other").table("window_readings", { id: Column.int() })
// @ts-expect-error a same-named table from another schema is not a matching argument
Q.count(t.id).pipe(Aggregate.distinct, Aggregate.orderBy(otherSchema.id))
// @ts-expect-error schema checking also applies when DISTINCT comes last
Q.count(t.id).pipe(Aggregate.orderBy(otherSchema.id), Aggregate.distinct)
const byId = Pg.Function.firstValue(Q.max(t.v), { orderBy: [{ value: Q.coalesce(t.id, 0) }] })
pg.render(Q.select({ byId }).pipe(Q.from(t), Q.groupBy(t.id)))
const byValue = Pg.Function.firstValue(Q.max(t.v), { orderBy: [{ value: Q.coalesce(t.v, 0) }] })
// @ts-expect-error the scalar wrapper still reads an ungrouped column
pg.render(Q.select({ byValue }).pipe(Q.from(t), Q.groupBy(t.id)))
const deep = Q.over(Q.count(Q.isNotNull(Q.count(Q.count(Q.literal(1))))))
// @ts-expect-error literal-only aggregates still cannot nest below the window
pg.render(Q.select({ deep }))

const sibling = Table.alias(t, "sibling")
const outerCount = Q.count(t.v).pipe(Aggregate.distinct)
const outer = Q.scalar(Q.select({ n: outerCount }))
const outerWithFrom = Q.scalar(Q.select({ n: outerCount }).pipe(Q.from(sibling), Q.limit(1)))
const windowed = Q.over(Q.count(outer))
// @ts-expect-error a subquery aggregating only outer columns groups the outer selection
pg.render(Q.select({ id: t.id, outer }).pipe(Q.from(t)))
// @ts-expect-error an unrelated inner source does not make the aggregate local
pg.render(Q.select({ id: t.id, outerWithFrom }).pipe(Q.from(t)))
// @ts-expect-error the subquery still groups the outer selection under a window
pg.render(Q.select({ id: t.id, windowed }).pipe(Q.from(t)))
pg.render(Q.select({ id: t.id, outer, windowed }).pipe(Q.from(t), Q.groupBy(t.id)))
const local = Q.scalar(Q.select({ n: Q.count(sibling.v).pipe(Aggregate.distinct) }).pipe(Q.from(sibling)))
const filtered = Q.scalar(Q.select({ n: Q.count(t.v).pipe(Aggregate.filter(Q.gt(sibling.id, 0))) }).pipe(Q.from(sibling)))
pg.render(Q.select({ id: t.id, local, filtered }).pipe(Q.from(t)))
// @ts-expect-error the local FILTER leaves t.v ungrouped in the outer selection
pg.render(Q.select({ id: t.id, filtered }).pipe(Q.from(t), Q.groupBy(t.id)))
pg.render(Q.select({ id: t.id, filtered }).pipe(Q.from(t), Q.groupBy(t.id, t.v)))

// Empty builders contribute no inputs, even when nested in a scalar fallback.
const docs = Table.make("aggregate_docs", {
  id: Column.int(),
  value: Pg.Column.jsonb(Schema.NullOr(Schema.String)).pipe(Column.nullable)
})
pg.render(Q.select({
  value: Q.coalesce(Q.coalesce(docs.value, null), Pg.Jsonb.buildArray()),
  id: docs.id, object: Pg.Jsonb.buildObject({}), jsonArray: Json.buildArray(), jsonObject: Json.buildObject({})
}).pipe(Q.from(docs), Q.orderBy(docs.id)))
pg.render(Q.select({ tuple: Pg.Jsonb.buildArray(Q.coalesce(Pg.Function.jsonbAgg(docs.value), Pg.Jsonb.buildArray())) }).pipe(Q.from(docs)))

// The subquery syntax does not isolate a call whose only argument belongs to t.
const sortByOuter = { orderBy: [{ value: outer }] } as const
const outerFilter = Aggregate.filter(Q.isNotNull(outer))
// @ts-expect-error the ORDER BY expression groups this SELECT
pg.render(Q.select({ id: t.id, n: Q.over(Q.count(t.v), sortByOuter) }).pipe(Q.from(t)))
// @ts-expect-error the PARTITION BY expression groups this SELECT too
pg.render(Q.select({ id: t.id, n: Q.over(Q.count(t.v), { partitionBy: [outer] }) }).pipe(Q.from(t)))
// @ts-expect-error an aggregate cannot take another aggregate of its own SELECT as input
pg.render(Q.select({ n: Q.count(outer) }).pipe(Q.from(t)))
// @ts-expect-error the FILTER expression cannot contain an aggregate of the same SELECT
pg.render(Q.select({ n: Q.count(t.id).pipe(outerFilter) }).pipe(Q.from(t)))
// @ts-expect-error local ordering cannot contain a second aggregate of this SELECT
pg.render(Q.select({ n: Q.count(t.id).pipe(Aggregate.orderBy(outer)) }).pipe(Q.from(t)))
// @ts-expect-error OVER does not relax the FILTER rule, even with explicit grouping
pg.render(Q.select({ n: Q.over(Q.count(t.id).pipe(outerFilter)) }).pipe(Q.from(t), Q.groupBy(t.id)))
// @ts-expect-error WHERE runs before the aggregate it would consume
Q.select({ id: t.id }).pipe(Q.from(t), Q.where(Q.isNotNull(outer)))
// @ts-expect-error JOIN ON also runs before aggregation
Q.select({ id: t.id }).pipe(Q.from(t), Q.innerJoin(sibling, Q.isNotNull(outer)))
// @ts-expect-error this aggregate cannot be its own grouping key
Q.select({ id: t.id }).pipe(Q.from(t), Q.groupBy(outer))

const fragment = Q.scalar(Q.select({ n: explicit`max(${t.v})` }))
// @ts-expect-error explicitly declared aggregate fragments also follow the nearest input
pg.render(Q.select({ id: t.id, fragment }).pipe(Q.from(t)))
const ordered = Q.scalar(Q.select({ n: Q.count(t.v) }).pipe(Q.from(sibling), Q.orderBy(sibling.id), Q.limit(1)))
const mixed = Q.scalar(Q.select({ n: plus(Q.max(t.v), sibling.id) }).pipe(Q.from(sibling), Q.limit(1)))
const ranked = Q.over(Q.count(t.id), sortByOuter)
pg.render(Q.select({ id: t.id, fragment, ordered, mixed, ranked }).pipe(Q.from(t), Q.groupBy(t.id)))
pg.render(Q.select({ id: t.id, n: Q.over(Q.count(t.v), { orderBy: [{ value: local }] }) }).pipe(Q.from(t)))
pg.render(Q.select({ n: Q.count(local) }).pipe(Q.from(t), Q.where(Q.isNotNull(local))))

// Mixed JSON builders expose a union of input nodes, including the aggregate.
const object = Pg.Jsonb.buildObject({ ids: Pg.Function.jsonbAgg(docs.id), value: docs.value })
const array = Pg.Jsonb.buildArray(Pg.Function.jsonbAgg(docs.id), docs.value)
// @ts-expect-error JSON object construction cannot hide an aggregate
pg.render(Q.select({ id: docs.id, object }).pipe(Q.from(docs)))
// @ts-expect-error JSON array construction cannot hide an aggregate
pg.render(Q.select({ id: docs.id, array }).pipe(Q.from(docs)))
pg.render(Q.select({ id: docs.id, object, array }).pipe(Q.from(docs), Q.groupBy(docs.id, docs.value)))

const max = Q.max(t.v).pipe(Aggregate.distinct)
const hidden = Q.scalar(Q.select({ n: max }))
const vals = Q.select({ v: sibling.v }).pipe(Q.from(sibling))
const directMember = Q.inSubquery(max, vals)
const member = Q.inSubquery(hidden, vals)
const anyMember = Q.compareAny(hidden, vals, "eq")
const aboveAll = Q.compareAll(hidden, vals, "gt")
const rows = Q.select({ id: t.id }).pipe(Q.from(t))
// @ts-expect-error the aggregate does not group the other coalesce operand
pg.render(Q.select({ id: t.id, n: Q.coalesce(hidden, t.v) }).pipe(Q.from(t), Q.groupBy(t.id)))
pg.render(Q.select({ id: t.id, n: Q.coalesce(hidden, t.id) }).pipe(Q.from(t), Q.groupBy(t.id)))
// @ts-expect-error the aggregate on the left of IN belongs to this SELECT
pg.render(Q.select({ id: t.id, directMember }).pipe(Q.from(t)))
// @ts-expect-error a scalar subquery on the left of IN can still group its parent
pg.render(Q.select({ id: t.id, member }).pipe(Q.from(t)))
// @ts-expect-error ANY also evaluates its left operand in this SELECT
pg.render(Q.select({ id: t.id, anyMember }).pipe(Q.from(t)))
// @ts-expect-error ALL also evaluates its left operand in this SELECT
pg.render(Q.select({ id: t.id, aboveAll }).pipe(Q.from(t)))
// @ts-expect-error the outer SELECT owns both calls, even inside the subquery
pg.render(Q.select({ n: Q.scalar(Q.select({ n: Q.count(max) })) }).pipe(Q.from(t), Q.groupBy(t.id)))
// @ts-expect-error an extra subquery does not change either aggregate's owner
pg.render(Q.select({ n: Q.scalar(Q.select({ n: Q.count(hidden) })) }).pipe(Q.from(t), Q.groupBy(t.id)))
// @ts-expect-error binding an aggregate's table after WHERE still makes the filter invalid
pg.render(Q.select({ id: t.id }).pipe(Q.where(Q.isNotNull(hidden)), Q.from(t)))
// @ts-expect-error LIMIT cannot consume this SELECT's aggregate
rows.pipe(Q.limit(max))
// @ts-expect-error OFFSET cannot consume this SELECT's aggregate through a subquery
rows.pipe(Q.offset(hidden))

const childFilter = Aggregate.filter(Q.gt(hidden, 0))
const childWindow = Q.scalar(Q.select({ n: Q.over(Q.count(t.id).pipe(childFilter)) }))
const childWhere = Q.exists(vals.pipe(Q.where(Q.gt(sibling.id, hidden))))
const childFiltered = Q.scalar(Q.select({ n: Q.count(sibling.v).pipe(childFilter) }).pipe(Q.from(sibling)))
const childOrdered = Q.scalar(Q.select({ n: Q.count(sibling.v).pipe(Aggregate.orderBy(hidden)) }).pipe(Q.from(sibling)))
// @ts-expect-error a child query's WHERE can itself refer to the outer aggregate
pg.render(Q.select({ id: t.id, childWhere }).pipe(Q.from(t)))
// @ts-expect-error the child owns count but its FILTER still aggregates this SELECT
pg.render(Q.select({ id: t.id, childFiltered }).pipe(Q.from(t)))
// @ts-expect-error a child count's ORDER BY still aggregates this SELECT
pg.render(Q.select({ id: t.id, childOrdered }).pipe(Q.from(t)))
pg.render(Q.select({
  id: t.id, directMember, member, anyMember, aboveAll, childWindow, childWhere, childFiltered, childOrdered,
  fallback: Q.coalesce(hidden, 0), rank: Q.rank({ orderBy: [{ value: hidden }] })
}).pipe(Q.from(t), Q.groupBy(t.id)))

// Outer references are constants inside a grouped LATERAL source. An
// aggregate over only those references would instead belong to its FROM.
const illegalBody = Q.select({ id: sibling.id, max }).pipe(Q.from(sibling))
// @ts-expect-error the owner of max would be the SELECT containing this source
illegalBody.pipe(Q.lateral("invalid_outer_max"))
// @ts-expect-error a scalar subquery does not change the aggregate's owner
Q.lateral(Q.select({ hidden }).pipe(Q.from(sibling)), "invalid_nested_max")
// @ts-expect-error a local aggregate still requires grouping the other local columns
Q.select({ id: sibling.id, max: Q.max(sibling.v) }).pipe(Q.from(sibling), Q.lateral("invalid_local_group"))
const related = Q.select({ id: t.id, max: Q.max(sibling.v).pipe(Aggregate.distinct) }).pipe(
  Q.from(sibling), Q.where(Q.eq(t.id, sibling.id)), Q.lateral("related")
)
const localFilter = Q.select({ max: Q.max(t.v).pipe(Aggregate.filter(Q.gt(sibling.id, 0))) }).pipe(
  Q.from(sibling), Q.lateral("local_filter")
)
const nestedMax = Q.scalar(Q.select({ n: Q.max(sibling.v) }))
const nested = Q.select({ nestedMax }).pipe(Q.from(sibling), Q.lateral("nested_max"))
pg.render(Q.select({ id: related.id, max: related.max, filtered: localFilter.max, nested: nested.nestedMax }).pipe(
  Q.from(t), Q.crossJoin(related), Q.crossJoin(localFilter), Q.crossJoin(nested)
))

// The parent owns max(t.v), while the local input makes the child own the
// enclosing max. A scalar wrapper is not an extra level of aggregation.
const child = Q.select({ v: Q.max(Q.coalesce(sibling.v, max)) }).pipe(Q.from(sibling), Q.where(Q.eq(sibling.id, t.id)))
const separate = Q.scalar(child)
pg.render(Q.select({ id: t.id, separate }).pipe(Q.from(t), Q.groupBy(t.id)))
// @ts-expect-error the parent still needs to group its own selected column
pg.render(Q.select({ id: t.id, separate }).pipe(Q.from(t)))
// @ts-expect-error these max calls both belong to t's SELECT
pg.render(Q.select({ v: Q.max(Q.coalesce(t.v, max)) }).pipe(Q.from(t)))
// @ts-expect-error an aggregate cannot take a window value as input
Q.max(Q.over(Q.max(t.v)))

const series = Pg.Query.generateSeries(1, Q.coalesce(hidden, 0))
const invalidSeries = Q.select({ id: t.id, n: series.value }).pipe(Q.from(t), Q.crossJoin(series))
// @ts-expect-error a table function cannot aggregate a preceding source in its own FROM
pg.render(invalidSeries)
// @ts-expect-error explicit grouping does not make the aggregate available in FROM
Pg.Executor.make().execute(invalidSeries.pipe(Q.groupBy(t.id, series.value)))
const localMaximum = Q.scalar(Q.select({ n: Q.max(sibling.v).pipe(Aggregate.distinct) }).pipe(Q.from(sibling)))
const safeSeries = Pg.Query.generateSeries(1, Q.coalesce(localMaximum, 0))
pg.render(Q.select({ id: t.id, n: safeSeries.value }).pipe(Q.from(t), Q.crossJoin(safeSeries)))

const literalMax = Q.max(Q.literal(1)).pipe(Aggregate.distinct)
const literalInput = Q.max(Q.coalesce(t.v, literalMax))
const literalChild = Q.scalar(Q.select({ n: literalInput }).pipe(Q.from(sibling)))
// @ts-expect-error the literal aggregate has no table dependency but is nested directly inside the same call
pg.render(Q.select({ literalChild }).pipe(Q.from(t)))
const literalQuery = Q.scalar(Q.select({ literalMax }))
const isolatedInput = Q.max(Q.coalesce(t.v, literalQuery))
pg.render(Q.select({ n: Q.scalar(Q.select({ isolatedInput }).pipe(Q.from(sibling), Q.limit(1))) }).pipe(Q.from(t)))

const shared = Q.max(t.v)
// @ts-expect-error the typed partition API takes scalar keys
Q.over(shared, { partitionBy: [shared] })
// @ts-expect-error the typed sort API takes scalar keys
Q.over(shared, { orderBy: [{ value: shared }] })
const sharedKey = Q.scalar(Q.select({ n: shared }))
const sharedWindow = Q.scalar(Q.select({ n: Q.over(shared, { partitionBy: [sharedKey], orderBy: [{ value: sharedKey }] }) }))
// @ts-expect-error using the shared expression in the window spec still groups its parent
pg.render(Q.select({ id: t.id, sharedWindow }).pipe(Q.from(t)))
pg.render(Q.select({ id: t.id, sharedWindow }).pipe(Q.from(t), Q.groupBy(t.id, t.v)))
