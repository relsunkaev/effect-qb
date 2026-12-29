import { Column, Function as F, Json, Projection, Query, Table } from "effect-qb"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

export const docs = Table.make("docs", { id: Column.int(), title: Column.text() })
export const read = Query.select({ id: docs.id }).pipe(Query.from(docs))
export const readWhere = read.pipe(Query.where(Query.gt(docs.id, 0)))
export const score = Trigram.similarity(docs.title, "word")
export const description = Projection.describe(docs.title)
export const metadata = Projection.compile(read).metadata
export const analysis = Pg.Compiler.compile(read).analysis
export const magnitudes = Query.select({
  previous: F.lag(docs.id, { spec: { orderBy: [{ value: docs.id }] }, default: 1 }),
  magnitude: F.abs(docs.id)
}).pipe(Query.from(docs))
export const sequence = Query.withRecursive(Query.select({ n: Query.literal(1) }), "seq", self =>
  Query.select({ n: F.add(self.n, 1) }).pipe(Query.from(self), Query.where(Query.lt(self.n, 3)))
)
export const token = Pg.Type.define({ name: "token", schema: Schema.NumberFromString })
const extra = Table.make("extra", { id: Column.int(), body: Column.text() })
export const joined = Query.select({ id: docs.id, body: extra.body }).pipe(
  Query.from(docs),
  Query.leftJoin(extra, Query.eq(docs.id, extra.id)),
  Query.where(Query.eq(docs.title, "purple"))
)
export const linked = Query.with("linked")
export const readLink = read.pipe(linked)
export const readIds = Query.select({ id: readLink.id }).pipe(Query.from(readLink))
export const returnId = Query.returning({ id: docs.id })
export const insertDoc = Query.insert(docs, { id: 123, title: "great" }).pipe(returnId)
export const updateDoc = Query.update(docs, { title: "great" }).pipe(Query.where(Query.eq(docs.id, 3)))
export const clearDocs = Query.delete(docs).pipe(Query.allowAllRows, returnId)
export const mergeDocs = Query.merge(docs, extra, Query.eq(docs.id, extra.id), {
  whenMatched: { update: { title: extra.body }, predicate: false },
  whenNotMatched: { values: { id: extra.id, title: extra.body }, predicate: null }
})

// Keep reusable clauses generic when a second package composes the exported declarations.
export const fromDocs = Query.from(docs)
export const withExtra = (enabled: boolean) => Query.when(enabled, Query.leftJoin(extra, Query.eq(docs.id, extra.id)))
export const groupByDoc = (enabled: boolean) => Query.when(enabled, Query.groupBy(docs.id))
export const isFirst = Query.eq(docs.id, 1)
export const onlyFirst = Query.where(isFirst)
export const maybeFirst = (enabled: boolean) => Query.when(enabled, onlyFirst)
export const byTitle = Query.orderBy(docs.title)
export const pageSize = Query.limit(5)
export const grouped = Query.select({ id: docs.id, count: Query.count(docs.id) }).pipe(
  fromDocs,
  Query.when(true, Query.groupBy(docs.id))
)
export const allIds = Query.unionAll(read, readWhere)
export const rendered = Pg.Renderer.make().render(allIds)
export const rows = Query.values([{ id: 2, title: "second" }])
export const arrays = Query.unnest({ id: [3], title: ["third"] }, "doc_batch")
export const pageNumbers = Pg.Query.generateSeries(1, 5)

const events = Table.make("events", {
  id: Column.int(),
  body: Pg.Column.jsonb(Schema.Struct({ title: Schema.String, amounts: Schema.Array(Schema.NumberFromString) }))
})
export const retitle = Pg.Jsonb.set(events.body.title, docs.title)
export const hasTitle = Pg.Jsonb.hasKey(events.body, "title")
const firstAmount = events.body.amounts[0]
export const projection = Query.select({
  event_id: Query.as(events.id, "event_id"),
  amount: firstAmount,
  text: firstAmount.pipe(Json.text),
  label: Query.case().when(Query.eq(events.id, 1), "first").else("other")
}).pipe(Query.from(events))
export const eventView = Pg.Schema.make("reports").view("event_amounts", projection)
export const fromView = Query.select({ amount: eventView.amount }).pipe(Query.from(eventView))

const numbers = Query.select({ page: pageNumbers.value }).pipe(Query.from(pageNumbers))
export const nestedPages = Query.select({
  present: Query.exists(numbers),
  first: Query.scalar(numbers.pipe(Query.limit(1))),
  contains: Query.inSubquery(2, numbers),
  qualifies: Query.compareAny(2, numbers, "eq")
})

export const duplicateKey = (error: Pg.PostgresDriverError) =>
  Pg.Errors.hasSqlState(error, "23505") ? error : undefined
