import { Column, Query, Table } from "effect-qb"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

export const docs = Table.make("docs", { id: Column.int(), title: Column.text() })
export const read = Query.select({ id: docs.id }).pipe(Query.from(docs))
export const readWhere = read.pipe(Query.where(Query.gt(docs.id, 0)))
export const score = Trigram.similarity(docs.title, "word")
export const token = Pg.Type.define({ name: "token", schema: Schema.NumberFromString })
const extra = Table.make("extra", { id: Column.int(), body: Column.text() })
export const joined = Query.select({ id: docs.id, body: extra.body }).pipe(
  Query.from(docs),
  Query.leftJoin(extra, Query.eq(docs.id, extra.id)),
  Query.where(Query.eq(docs.title, "purple"))
)
export const readLink = read.pipe(Query.with("linked"))
export const readIds = Query.select({ id: readLink.id }).pipe(Query.from(readLink))
export const insertDoc = Query.insert(docs, { id: 123, title: "great" }).pipe(Query.returning({ id: docs.id }))
export const updateDoc = Query.update(docs, { title: "great" }).pipe(Query.where(Query.eq(docs.id, 3)))
