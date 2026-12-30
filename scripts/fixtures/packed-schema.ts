import * as Schema from "effect/Schema"
import { Column, Index, PrimaryKey, Query, Table, Unique } from "effect-qb"
import { Column as PgColumn, Executor, Function as PgFunction, Schema as PgSchema } from "effect-qb/postgres"

const Profile = Schema.Struct({ count: Schema.NumberFromString })

export const accounts = Table.make("accounts", {
  id: Column.text().pipe(Column.primaryKey),
  profile: PgColumn.jsonb(Profile)
})

export const documents = Table.make("documents", {
  id: Column.int().pipe(Column.primaryKey),
  payload: Column.json(Profile)
}).pipe(Unique.make((table) => table.id))

export const archived = PgSchema.make("archive").table("accounts", {
  profile: PgColumn.jsonb(Profile).pipe(PgColumn.checkJsonSchema())
})

export const indexed = PgSchema.make("archive").table("indexed", {
  id: Column.int(),
  slug: Column.text(),
  label: Column.text().pipe(Column.nullable)
}, Index.make(t => t.label), Unique.make(t => t.slug), PrimaryKey.make(t => t.id, PrimaryKey.named("indexed_pk")))

export const nullableDocuments = Table.make("nullable_documents", {
  payload: Column.json(Profile).pipe(Column.nullable)
})

export class AccountRecord extends Table.Class<AccountRecord>("account_records")({
  id: Column.int().pipe(Column.primaryKey),
  profile: PgColumn.jsonb(Profile)
}) {}

export const measurements = PgSchema.make("lab").table("measurements", {
  id: PgColumn.int8().pipe(Column.primaryKey),
  measuredOn: Column.date(),
  receivedAt: PgColumn.timestamptz().pipe(Column.nullable),
  sampleIds: PgColumn.int8().pipe(PgColumn.array())
})

export const insertMeasurements = (rows: readonly Table.InsertOf<typeof measurements>[]) =>
  Executor.insertMany(measurements, rows)

const metrics = PgSchema.make("metrics")
export const readingIds = metrics.sequence("reading_ids", { start: 10 })
export const positive = metrics.domain("positive", Column.int(), value => Query.gt(value, 0))
export const readings = metrics.table("readings", {
  id: PgColumn.int8().pipe(Column.default(PgFunction.nextVal(readingIds))),
  amount: positive.column(),
  profile: PgColumn.jsonb(Profile)
})
export const recent = metrics.view("recent", Query.select({
  value: readings.amount,
  detail: { profile: readings.profile }
}).pipe(Query.from(readings), Query.where(Query.gt(readings.amount, 3))))
