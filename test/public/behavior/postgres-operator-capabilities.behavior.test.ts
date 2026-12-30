import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Aggregate, Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const pg = Pg.Renderer.make()
const tx = Table.make("tx", { xid: Pg.Column.custom(Schema.Number, Pg.Type.xid()) })
const ids = Q.select({ id: tx.xid }).pipe(Q.from(tx))

test("PostgreSQL xid can hash and compare for equality without ordering", () => {
  expect(pg.render(ids.pipe(Q.distinct())).sql).toContain("select distinct")
  expect(pg.render(ids.pipe(Q.groupBy(tx.xid))).sql).toContain("group by")
  expect(() => Q.eq(tx.xid, tx.xid)).not.toThrow()
  expect(() => Q.compareAny(tx.xid, ids, "eq")).not.toThrow()
  expect(() => Q.lt(tx.xid, tx.xid as never)).toThrow("inequality")
  expect(() => Q.between(tx.xid, tx.xid as never, tx.xid as never)).toThrow("inequality")
  expect(() => Q.compareAll(tx.xid, ids as never, "gt")).toThrow("inequality")
  expect(() => Q.min(tx.xid as never)).toThrow("min on xid")
  expect(() => Q.max(Q.column("cid", Pg.Type.cid()) as never)).toThrow("max on cid")
  expect(() => Q.max(Q.column("wide", Pg.Type.xid8()))).not.toThrow()
  expect(() => Aggregate.orderBy(tx.xid as never)).toThrow("ordered scalar")
  const spec = { orderBy: [{ value: tx.xid }] } as const
  const ordered = Q.select({ rank: Q.rowNumber(spec) }).pipe(Q.from(tx))
  expect(() => pg.render(ordered as never)).toThrow(Q.UnsupportedCapabilityError)
})

test("portable JSON grouping, sort and deduplication depend on the selected engine", () => {
  const t = Table.make("items", { doc: Column.json(Schema.String) })
  const docs = Q.select({ doc: t.doc }).pipe(Q.from(t))
  const aggregate = Q.select({ count: Q.count(t.doc).pipe(Aggregate.distinct) }).pipe(Q.from(t))
  for (const query of [docs.pipe(Q.distinct()), docs.pipe(Q.groupBy(t.doc)), docs.pipe(Q.orderBy(t.doc)),
    aggregate, Q.union(docs, docs), Q.intersect(docs, docs), Q.except(docs, docs)]) {
    expect(() => pg.render(query as never)).toThrow(Q.UnsupportedCapabilityError)
    expect(() => My.Renderer.make().render(query)).not.toThrow()
    expect(() => Sq.Renderer.make().render(query)).not.toThrow()
  }
  expect(pg.render(Q.unionAll(docs, docs)).sql).toContain("union all")
})
