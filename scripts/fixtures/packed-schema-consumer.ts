import type * as Effect from "effect/Effect"
import type { BaseSelectType, BigIntString, InstantString, LocalDateString } from "effect-qb"
import type { BulkInsertError, PostgresDriverError, PostgresErrorFields, PostgresErrorLike, PostgresQueryContext } from "effect-qb/postgres"
import { Column, Query, Table } from "effect-qb"
import { AccountRecord, accounts, archived, documents, indexed, insertMeasurements, measurements, nullableDocuments, positive, readingIds, readings, recent } from "./dist/schema.js"
import { recordMeasurements } from "./dist/writes.js"

const account: Table.InsertOf<typeof accounts> = { id: "a1", profile: { count: 2 } }
const document: Table.InsertOf<typeof documents> = { id: 1, payload: { count: 2 } }
const archive: Table.InsertOf<typeof archived> = { profile: { count: 2 } }
const change: Table.UpdateOf<typeof indexed> = { label: null }
// @ts-expect-error emitted declarations retain the key after multiple options
const invalidChange: Table.UpdateOf<typeof indexed> = { id: 1 }
Query.upsert(indexed, { id: 1, slug: "entry" }, "id")
Query.upsert(indexed, { id: 1, slug: "entry" }, "slug")
// @ts-expect-error a plain index is not a unique constraint
Query.upsert(indexed, { id: 1, slug: "entry" }, "label")
const nullableDocument: Table.InsertOf<typeof nullableDocuments> = { payload: null }
const accountRecord: Table.InsertOf<typeof AccountRecord> = { id: 1, profile: { count: 2 } }

// @ts-expect-error insert values are decoded
const invalid: Table.InsertOf<typeof accounts> = { id: "a2", profile: { count: "2" } }

const plan = Query.select({ count: accounts.profile.count }).pipe(Query.from(accounts))
const row: Query.ResultRow<typeof plan> = { count: "2" }
// @ts-expect-error JSON paths return stored values
const invalidRow: Query.ResultRow<typeof plan> = { count: 2 }

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
type Measurement = Table.SelectOf<typeof measurements>
type WriteFailure = Effect.Error<ReturnType<typeof insertMeasurements>>
type RecordFailure = Effect.Error<ReturnType<typeof recordMeasurements>>
type UnknownState = Extract<RecordFailure, { _tag: "@postgres/unknown/sqlstate" }>

type MeasurementId = Assert<Equal<Measurement["id"], BigIntString>>
type MeasurementDate = Assert<Equal<Measurement["measuredOn"], LocalDateString>>
type ReceivedAt = Assert<Equal<Measurement["receivedAt"], InstantString | null>>
type SampleIds = Assert<Equal<Measurement["sampleIds"], readonly BigIntString[]>>
type BaseDate = Assert<Equal<BaseSelectType<ReturnType<typeof Column.date>>, LocalDateString>>
type BulkFailure = Assert<Equal<WriteFailure, BulkInsertError | PostgresDriverError>>
type RawError = Assert<Equal<UnknownState["raw"], PostgresErrorLike>>
type ErrorContext = Assert<Equal<UnknownState["query"], PostgresQueryContext | undefined>>
type ErrorFields = Assert<Equal<Pick<UnknownState, keyof PostgresErrorFields>, PostgresErrorFields>>

declare const measurement: Measurement
insertMeasurements([measurement])
// @ts-expect-error unbranded strings cannot replace a BIGINT identifier
insertMeasurements([{ ...measurement, id: "1" }])

const qualifiedSequence: "metrics.reading_ids" = readingIds.qualifiedName()
const qualifiedDomain: "metrics.positive" = positive.qualifiedName()
const reading: Table.InsertOf<typeof readings> = { amount: 4, profile: { count: 7 } }
const latest = Query.select({
  amount: recent.value, profile: recent.detail.profile, stored: recent.detail.profile.count
}).pipe(Query.from(recent))
type Latest = Query.ResultRow<typeof latest>
type PositiveAmount = Assert<Equal<Latest["amount"], number>>
type Decoded = Assert<Equal<Latest["profile"]["count"], number>>
type Stored = Assert<Equal<Latest["stored"], string>>
// @ts-expect-error the domain keeps the base column's insert type
const badReading: Table.InsertOf<typeof readings> = { amount: "4", profile: { count: 7 } }
// @ts-expect-error views remain read-only across declaration boundaries
Query.delete(recent)
