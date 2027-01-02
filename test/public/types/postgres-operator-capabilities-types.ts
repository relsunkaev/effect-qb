import * as Schema from "effect/Schema"
import { Aggregate, Column, Query as Q, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const pg = Pg.Renderer.make()
const tx = Table.make("tx", {
  xid: Pg.Column.custom(Schema.Number, Pg.Type.xid()),
  cid: Pg.Column.custom(Schema.Number, Pg.Type.cid()),
  wide: Pg.Column.custom(Schema.String, Pg.Type.xid8()),
  poly: Pg.Column.custom(Schema.Unknown, Pg.Type.box()),
  doc: Pg.Column.jsonb(Schema.String)
})
const ids = Q.select({ id: tx.xid }).pipe(Q.from(tx))
pg.render(ids.pipe(Q.distinct()))
pg.render(ids.pipe(Q.groupBy(tx.xid)))
pg.render(ids.pipe(Q.where(Q.eq(tx.xid, tx.xid))))
pg.render(ids.pipe(Q.where(Q.lt(tx.wide, tx.wide))))
pg.render(ids.pipe(Q.where(Q.lt(tx.poly, tx.poly))))
pg.render(ids.pipe(Q.where(Q.compareAny(tx.xid, ids, "eq"))))
pg.render(ids.pipe(Q.where(Q.compareAll(tx.xid, ids, "neq"))))
// @ts-expect-error native equality for xid does not imply ordering
Q.lt(tx.xid, tx.xid)
// @ts-expect-error BETWEEN requires <= and >=
Q.between(tx.xid, tx.xid, tx.xid)
// @ts-expect-error ANY requires the chosen comparison operator
Q.compareAny(tx.xid, ids, "gt")
// @ts-expect-error ALL requires the chosen comparison operator
Q.compareAll(tx.xid, ids, "lte")
// @ts-expect-error a free column has the same operator restrictions
Q.gte(Q.column("x", Pg.Type.xid()), Q.column("y", Pg.Type.xid()))
// @ts-expect-error arrays delegate ordering to their element type
Q.lt(Q.column("x", Pg.Type.array(Pg.Type.xid())), Q.column("y", Pg.Type.array(Pg.Type.xid())))
// @ts-expect-error xid is hashable but has no default sort operator
pg.render(ids.pipe(Q.orderBy(tx.xid)))
// @ts-expect-error box has a < operator but no default sort operator
pg.render(ids.pipe(Q.orderBy(tx.poly)))
pg.render(Q.select({ first: Q.min(tx.wide), last: Q.max(tx.wide) }).pipe(Q.from(tx)))
// @ts-expect-error PostgreSQL defines min(xid8) but no min(xid)
Q.min(tx.xid)
// @ts-expect-error cid has no max aggregate
Q.max(tx.cid)
// @ts-expect-error order terms inside aggregates require a sorter too
Aggregate.orderBy(tx.xid)
// @ts-expect-error window ordering needs a btree operator
pg.render(Q.select({ rank: Q.rowNumber({ orderBy: [{ value: tx.xid }] }) }).pipe(Q.from(tx)))
// @ts-expect-error even PARTITION BY uses sorting in a PostgreSQL window
pg.render(Q.select({ rank: Q.lag(tx.wide, { spec: {
  orderBy: [{ value: tx.wide }], partitionBy: [tx.xid]
} }) }).pipe(Q.from(tx)))

const docs = Table.make("docs", { id: Column.int(), doc: Column.json(Schema.String) })
const projected = Q.select({ nested: { doc: docs.doc } }).pipe(Q.from(docs))
const distinct = projected.pipe(Q.distinct())
const group = Q.select({ count: Q.count(docs.doc) }).pipe(Q.from(docs), Q.groupBy(docs.doc))
const ordered = projected.pipe(Q.orderBy(docs.doc))
const count = Q.select({ count: Q.count(docs.doc).pipe(Aggregate.distinct) }).pipe(Q.from(docs))
const data = Q.select({ doc: docs.doc }).pipe(Q.from(docs))
// @ts-expect-error ordinary PostgreSQL json has no equality operator
pg.render(distinct)
// @ts-expect-error grouping plain json fails even when projecting only a count
pg.render(group)
// @ts-expect-error ordering plain json needs an explicit conversion
pg.render(ordered)
// @ts-expect-error aggregate DISTINCT also sorts its arguments
pg.render(count)
// @ts-expect-error UNION deduplicates rows
pg.render(Q.union(data, data))
pg.render(Q.unionAll(data, data))
pg.render(Q.select({ text: Q.cast(docs.doc, Type.text()) }).pipe(Q.from(docs), Q.distinct()))
pg.render(Q.select({ doc: tx.doc }).pipe(Q.from(tx), Q.distinct(), Q.groupBy(tx.doc), Q.orderBy(tx.doc)))
for (const plan of [distinct, group, ordered, count, Q.union(data, data)]) {
  My.Renderer.make().render(plan)
  Sq.Renderer.make().render(plan)
}
