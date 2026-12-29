import { Aggregate, Column, Query as Q, Scalar, Statement, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
const rows = Table.make("readings", { id: Column.int(), label: Column.text(), active: Column.boolean() })
const other = Table.alias(rows, "other")
const pg = Pg.Renderer.make()
const enabled = Aggregate.filter(rows.active)
const count = Q.count(rows.id).pipe(Aggregate.distinct, enabled, Aggregate.orderBy(rows.id, "desc"))
const query = Q.select({ count, maximum: Q.max(rows.id).pipe(enabled) }).pipe(Q.from(rows))
type Requirements = Assert<Equal<Q.RequirementsOf<typeof query>, "aggregateFilter" | "aggregateOrder">>
type Engines = Assert<Equal<Q.DialectsOf<typeof query>, "postgres" | "sqlite">>
type Row = Assert<Equal<Q.ResultRow<typeof query>, { readonly count: Scalar.BigIntString; readonly maximum: number | null }>>
pg.render(query)
Sq.Renderer.make().render(query)
// @ts-expect-error FILTER and local ORDER BY are unsupported by MySQL
My.Renderer.make().render(query)
const mysql = My.Function.sum(rows.id).pipe(Aggregate.distinct)
My.Renderer.make().render(Q.select({ mysql }).pipe(Q.from(rows)))
// @ts-expect-error dialect-specific aggregates cannot receive foreign modifiers
My.Function.sum(rows.id).pipe(enabled)

const restricted = Q.count(rows.id).pipe(Aggregate.filter(Q.regexMatch(other.label, "ok")))
const filtered = Q.select({ restricted }).pipe(Q.from(rows))
// @ts-expect-error the filter still depends on the other alias
pg.render(filtered)
const joined = filtered.pipe(Q.innerJoin(other, Q.eq(rows.id, other.id)))
pg.render(joined)
type Nested = Assert<Equal<Q.RequirementsOf<typeof joined>, "aggregateFilter" | "regex">>
// @ts-expect-error the filter uses a server-only operator
Sq.Renderer.make().render(joined)
const ordered = Pg.Function.arrayAgg(rows.id).pipe(Aggregate.orderBy(other.label), Aggregate.orderBy(rows.id))
// @ts-expect-error local ordering still depends on the other alias
pg.render(Q.select({ ordered }).pipe(Q.from(rows)))
const p50 = Pg.Function.percentileCont(0.5, rows.id).pipe(enabled)
const report = Q.select({ p50, ordered }).pipe(Q.from(rows), Q.innerJoin(other, Q.eq(rows.id, other.id)))
pg.render(report)
type Report = Assert<Equal<Q.ResultRow<typeof report>, { readonly p50: number | null; readonly ordered: readonly number[] | null }>>
type Features = Assert<Equal<Q.RequirementsOf<typeof report>, "aggregateFilter" | "aggregateOrder" | "orderedSet">>
// @ts-expect-error ordered-set aggregates are PostgreSQL-specific
Sq.Renderer.make().render(report)
// @ts-expect-error continuous percentiles require a numeric scalar
Pg.Function.percentileCont(0.5, rows.label)
// @ts-expect-error ordered sets cannot use an aggregate as their sorted argument
Pg.Function.percentileCont(0.5, Q.max(rows.id))
// @ts-expect-error WITHIN GROUP already specifies ordering
p50.pipe(Aggregate.orderBy(rows.id))
// @ts-expect-error ordered sets do not support DISTINCT
p50.pipe(Aggregate.distinct)
// @ts-expect-error ordered sets do not support OVER
Q.over(p50)
// @ts-expect-error OVER cannot combine with DISTINCT
Q.over(Q.count(rows.id).pipe(Aggregate.distinct))
// @ts-expect-error OVER cannot combine with local ORDER BY
Pg.Function.over(ordered)
const over = Q.over(Q.count(rows.id).pipe(enabled))
pg.render(Q.select({ over }).pipe(Q.from(rows)))
// @ts-expect-error FILTER must precede OVER
over.pipe(enabled)
// @ts-expect-error FILTER cannot contain an aggregate
Aggregate.filter(Q.gt(Q.max(rows.id), 1))
// @ts-expect-error FILTER must be boolean
Aggregate.filter(rows.label)
// @ts-expect-error aggregate-local ordering must be scalar
Aggregate.orderBy(Q.max(rows.id))
// @ts-expect-error no duplicate filters
count.pipe(enabled)
// @ts-expect-error no duplicate distinct modifiers
count.pipe(Aggregate.distinct)
// @ts-expect-error DISTINCT may order only by argument columns
Q.count(rows.id).pipe(Aggregate.distinct, Aggregate.orderBy(rows.label))
// @ts-expect-error same restriction applies when DISTINCT is added last
Q.count(rows.id).pipe(Aggregate.orderBy(other.id), Aggregate.distinct)
// @ts-expect-error a scalar wrapper over an aggregate is not an aggregate call
Pg.Function.upper(Q.max(rows.label)).pipe(enabled)
// @ts-expect-error a scalar column is not an aggregate
rows.id.pipe(Aggregate.distinct)
const nested = Q.count(Pg.Function.arrayAgg(rows.id))
// @ts-expect-error a collection is already aggregated
pg.render(Q.select({ nested }).pipe(Q.from(rows)))
// @ts-expect-error no same-scope nested aggregates
pg.render(Q.select({ n: Q.min(Pg.Function.stringAgg(rows.label, ",")) }).pipe(Q.from(rows)))
// @ts-expect-error a window result cannot be aggregated directly
Pg.Function.max(over)
// @ts-expect-error sum needs a row-level input without OVER
pg.render(Q.select({ sum: Pg.Function.sum(p50) }).pipe(Q.from(rows)))
// @ts-expect-error avg needs a row-level input without OVER
My.Renderer.make().render(Q.select({ avg: My.Function.avg(mysql) }).pipe(Q.from(rows)))
// @ts-expect-error avg needs a row-level input without OVER
Sq.Renderer.make().render(Q.select({ avg: Sq.Function.avg(Sq.Function.sum(rows.id)) }).pipe(Q.from(rows)))
pg.render(Q.select({ n: Q.over(nested), sum: Q.over(Pg.Function.sum(Q.count(rows.id))) }).pipe(Q.from(rows)))
const grouped = query.pipe(Q.with("grouped"))
pg.render(Q.select({ n: Q.count(grouped.count), total: Pg.Function.sum(grouped.maximum) }).pipe(Q.from(grouped)))
pg.render(Q.select({ n: Q.count(Q.scalar(Q.select({ n: Q.count(rows.id) }).pipe(Q.from(rows)))) }))
const star = Pg.Function.defineAggregate({ name: "count", parameters: [], returns: Pg.Type.int8(), nullability: "never", readOnly: true })
pg.render(Q.select({ active: star().pipe(enabled) }).pipe(Q.from(rows)))
// @ts-expect-error COUNT(*) has no argument to deduplicate
star().pipe(Aggregate.distinct)
// @ts-expect-error no local ordering of zero-argument aggregates
star().pipe(Aggregate.orderBy(rows.label))
const best = Pg.Function.defineAggregate({ name: "max", parameters: [Type.text()], returns: Type.text(), readOnly: true })
const bestLabel = best(rows.label).pipe(Aggregate.orderBy(rows.label), Aggregate.distinct, enabled)
pg.render(Q.select({ bestLabel }).pipe(Q.from(rows), Q.having(Q.isNotNull(bestLabel))))
const first = Pg.Function.jsonbAgg(rows.id).pipe(Aggregate.orderBy(rows.id))[0]!
pg.render(Q.select({ first }).pipe(Q.from(rows)))
const amounts = Table.make("amounts", { n: Column.bigint() })
// @ts-expect-error bigint becomes JSON text, so ordering the DISTINCT argument changes the sort order
Pg.Function.jsonbAgg(amounts.n).pipe(Aggregate.distinct, Aggregate.orderBy(amounts.n))
// @ts-expect-error the same restriction applies when DISTINCT is added last
Pg.Function.jsonAgg(amounts.n).pipe(Aggregate.orderBy(amounts.n), Aggregate.distinct)
Pg.Function.jsonbObjectAgg(amounts.n, amounts.n).pipe(Aggregate.distinct, Aggregate.orderBy(amounts.n))
Pg.Function.jsonbAgg(rows.id).pipe(Aggregate.distinct, Aggregate.orderBy(rows.id))
const read = Statement.make({ min: rows.id }, ({ min }) => Q.select({
  n: Q.count(rows.id).pipe(Aggregate.filter(Q.gt(rows.id, min)))
}).pipe(Q.from(rows)))
Pg.Executor.make().prepare(read).execute({ min: 1 })
// @ts-expect-error FILTER retains named parameter types
Pg.Executor.make().prepare(read).execute({ min: "bad" })
