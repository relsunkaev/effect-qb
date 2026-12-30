import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type * as SqlClient from "effect/sql/SqlClient"
import { Column, Table, Query, Unique } from "effect-qb"
import * as Bulk from "effect-qb/postgres/bulk"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const events = Table.make("events", {
  id: Column.int().pipe(Column.primaryKey),
  code: Column.text().pipe(Column.unique),
  amount: Column.int(),
  note: Column.text().pipe(Column.nullable),
  data: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
})
const other = Table.make("other", { id: Column.int(), code: Column.text() })
const rows = [{ id: 1, code: "a", amount: 20, data: { count: 1 } }]
const returning = { id: events.id, event: { data: events.data, label: events.note } }
const run = Bulk.upsert(events, rows, {
  target: ["code"], update: { amount: Query.excluded(events.amount) }, returning
})
const write = Bulk.upsert(events, rows, { target: "id", update: { note: "added" } })
const ignore = Bulk.upsert(events, rows, { target: ["id"], returning })
const stream = Stream.fromIterable(rows).pipe(Stream.run(Bulk.insertSink(events, { transaction: "batch" })))
type Returned = readonly {
  readonly id: number
  readonly event: { readonly data: { readonly count: number }; readonly label: string | null }
}[]
type Output = Expect<Equal<Effect.Success<typeof run>, Returned>>
type Skipping = Expect<Equal<Effect.Success<typeof ignore>, Returned>>
type Nothing = Expect<Equal<Effect.Success<typeof write>, void>>
type Live = Expect<Equal<Effect.Services<typeof stream>, SqlClient.SqlClient>>
type Failures = Expect<Equal<Effect.Error<typeof stream>, Bulk.InsertSinkError<"batch">>>
type WriteFailures = Expect<Equal<Effect.Error<typeof write>, Pg.PostgresDriverError | Pg.BulkInsertError>>

const invalid = [{ ...rows[0]!, extra: true }]
// @ts-expect-error reject excess input columns even in variables
Bulk.upsert(events, invalid, { target: "code" })
// @ts-expect-error unknown input columns
Bulk.insert(events, invalid)
// @ts-expect-error the encoded JSON representation is not an application value
Bulk.upsert(events, [{ ...rows[0]!, data: { count: "1" } }], { target: "id" })
// @ts-expect-error stream must contain the required fields
Stream.make({ id: 1 }).pipe(Stream.run(Bulk.insertSink(events)))
// @ts-expect-error unsupported transaction policy
Bulk.insertSink(events, { transaction: "none" })
// @ts-expect-error conflict target is not unique
Bulk.upsert(events, rows, { target: ["amount"] })
// @ts-expect-error empty target
Bulk.upsert(events, rows, { target: [] })
// @ts-expect-error missing target
Bulk.upsert(events, rows, { target: "missing" })
// @ts-expect-error primary key cannot be updated
Bulk.upsert(events, rows, { target: "id", update: { id: 1 } })
// @ts-expect-error no unknown assignments
Bulk.upsert(events, rows, { target: "id", update: { note: "a", bad: true } })
// @ts-expect-error omit the update for DO NOTHING
Bulk.upsert(events, rows, { target: "id", update: {} })
// @ts-expect-error wrong update field type
Bulk.upsert(events, rows, { target: "id", update: { amount: Query.excluded(events.code) } })
// @ts-expect-error unknown assignment source
Bulk.upsert(events, rows, { target: "id", update: { amount: other.id } })
// @ts-expect-error no aggregates in assignments
Bulk.upsert(events, rows, { target: "id", update: { amount: Query.count(events.id) } })
// @ts-expect-error expressions from other tables are out of scope
Bulk.upsert(events, rows, { target: "id", returning: { unrelated: other.id } })
// @ts-expect-error empty projection
Bulk.insert(events, rows, { returning: {} })
// @ts-expect-error no aggregates in RETURNING
Bulk.insert(events, rows, { returning: { n: Query.count(events.id) } })
const mysql = Table.make("mysql", { n: My.Column.custom(Schema.Number, My.Type.tinyint()) })
// @ts-expect-error MySQL tables cannot be streamed into PostgreSQL
Bulk.insertSink(mysql)
// @ts-expect-error returning expressions must use compatible dialects
Bulk.insert(events, rows, { returning: { x: My.Function.divide(4, 2) } })
const syncData = (values: readonly Table.InsertOf<typeof events>[]) => Pg.Bulk.upsert(events, values, {
  target: ["id"],
  update: { data: Query.excluded(events.data) },
  returning
})
type CodecOutput = Expect<Equal<Effect.Success<ReturnType<typeof syncData>>, Returned>>
// @ts-expect-error EXCLUDED is available only in ON CONFLICT
Bulk.upsert(events, rows, { target: "id", returning: { nested: { code: Query.excluded(events.code) } } })
const foreign = Table.make("foreign", { otherAmount: Column.int() })
// @ts-expect-error the excluded column must exist in the target
Bulk.upsert(events, rows, { target: "id", update: { amount: Query.excluded(foreign.otherAmount) } })

const keyed = Table.make("keyed", { id: Column.int().pipe(Column.primaryKey), value: Column.text() })
const unkeyed = Table.make("unkeyed", { id: Column.int(), value: Column.text() })
const either = Math.random() ? keyed : unkeyed
Bulk.insert(either, [{ id: 1, value: "ok" }])
// @ts-expect-error the conflict target must be unique on every table
Bulk.upsert(either, [], { target: "id" })
// @ts-expect-error the projected column must be in scope on every branch
Bulk.insert(either, [], { returning: { id: keyed.id } })
const conditional = Math.random() ? keyed : other
// @ts-expect-error the common id cannot satisfy either table's required input
Bulk.insert(conditional, [{ id: 1 }])
// @ts-expect-error the stream must be valid for both tables
Stream.make({ id: 1 }).pipe(Stream.run(Bulk.insertSink(conditional)))
const composite = other.pipe(Unique.make(t => [t.id, t.code]))
Bulk.upsert(composite, [{ id: 1, code: "a" }], { target: ["code", "id"] })
// @ts-expect-error one column of a composite constraint cannot arbitrate an upsert
Bulk.upsert(composite, [], { target: ["id"] })

const different = Table.make("different", { code: Column.int() })
// @ts-expect-error EXCLUDED.code is text in this table, even if another table has an integer code
Bulk.upsert(events, rows, { target: "id", update: { amount: Query.excluded(different.code) } })
// @ts-expect-error wrapping an absent excluded column in a function does not make it valid
Bulk.upsert(events, rows, { target: "id", update: { amount: Query.coalesce(Query.excluded(foreign.otherAmount), events.amount) } })
// @ts-expect-error excluded is unavailable inside a RETURNING function
Bulk.insert(events, rows, { returning: { code: Query.coalesce(Query.excluded(events.code), events.code) } })
// @ts-expect-error a nested selection cannot contain excluded inside a unary operator
Bulk.upsert(events, rows, { target: "id", returning: { info: { code: Pg.Function.upper(Query.excluded(events.code)) } } })
Bulk.upsert(events, rows, { target: "id", update: { amount: Query.coalesce(Query.excluded(events.amount), events.amount) } })
// @ts-expect-error a same-named, same-typed column must still come from this table
Bulk.upsert(events, rows, { target: "id", update: { code: Query.excluded(other.code) } })
Bulk.upsert(events, rows, { target: "id", update: { code: Pg.Function.upper(Query.excluded(events.code)) } })

declare const ambiguous: "code" | "id"
// @ts-expect-error either input column could be code
Bulk.upsert(composite, [], { target: [ambiguous, "code"] })
const deferred = Table.make("deferred", {
  code: Column.text().pipe(Pg.Column.unique.options({ deferrable: true }))
})
// @ts-expect-error a deferred constraint cannot arbitrate an upsert
Bulk.upsert(deferred, [], { target: ["code"] })
