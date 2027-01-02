import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Bulk from "effect-qb/postgres/bulk"
import * as Copy from "effect-qb/postgres/copy"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T
const events = Table.make("events", {
  id: Column.int().pipe(Column.primaryKey),
  note: Column.text().pipe(Column.nullable),
  revision: Column.int().pipe(Column.default(Query.literal(1))),
  generated: Column.int().pipe(Column.generated(Query.literal(2)))
})
const other = Table.make("other", { id: Column.int() })
const row = { id: 1 }
const valid = Stream.make(row)
const typo = Stream.make({ ...row, typo: true })
const validate = Bulk.validateRows(events)
declare const driver: Copy.Driver<number>
const bulk = Bulk.insertSink(events, { validated: true })
const copy = Copy.into(events, { columns: ["id"], driver, validated: true })
const validated = valid.pipe(validate)
const widened: Stream.Stream<Bulk.ValidatedRow<typeof events>, Bulk.BulkRowError> = validated
widened.pipe(Stream.run(bulk))
validated.pipe(Stream.run(copy))
validated.pipe(Bulk.insertStream(events))
validated.pipe(Copy.insertStream(events, { columns: ["id"], driver }))
// @ts-expect-error extra producer columns must not pass validation
typo.pipe(validate)
// @ts-expect-error reject extra fields even on one branch
valid.pipe(Stream.concat(typo), validate)
// @ts-expect-error reject generated columns
Stream.make({ id: 1, generated: 1 }).pipe(validate)
// @ts-expect-error the validated sink requires a checked producer
typo.pipe(Stream.run(bulk))
// @ts-expect-error the COPY sink also requires a checked producer
typo.pipe(Stream.run(copy))
const unchecked: Stream.Stream<Table.InsertOf<typeof events>> = typo
// @ts-expect-error widening does not prove the columns were checked
unchecked.pipe(Stream.run(bulk))
// @ts-expect-error the producer was validated against another table
valid.pipe(Bulk.validateRows(other), Stream.run(copy))
// @ts-expect-error a selected COPY field must still be supplied
validated.pipe(Stream.run(Copy.into(events, { columns: ["id", "note"], driver, validated: true })))
// @ts-expect-error a checked producer must still omit columns excluded from COPY
Stream.make({ id: 1, revision: 1 }).pipe(validate, Stream.run(copy))

const budget = { maxParameters: 1, checkRowWidth: true } as const
const data = Table.make("data", { id: Column.int(), payload: Pg.Column.jsonb(Schema.NullOr(Schema.Boolean)) })
Bulk.insert(events, [row, { id: 2, note: null }, { id: 3, note: undefined }], budget)
Bulk.insert(events, [{ id: 1, revision: 2 }], { maxParameters: 1 })
Pg.Executor.insertMany(events, [row], budget)
valid.pipe(Bulk.insertStream(events, budget))
Bulk.insertSink(events, budget)
const flags = Table.make("flags", { id: Column.int(), flag: Column.boolean() })
Bulk.insert(flags, [{ id: 1, flag: true }], budget)
Bulk.insert(events, [{ id: 1, revision: 2 }], { ...budget, maxParameters: 2 })
Bulk.insert(data, [{ id: 1, payload: null }], { ...budget, maxParameters: 65535 })
// @ts-expect-error a supplied defaulted column consumes a parameter
Bulk.insert(events, [{ id: 1, revision: 2 }], budget)
// @ts-expect-error the second row alone is too wide
Pg.Executor.insertMany(events, [row, { id: 2, note: "extra" }], budget)
// @ts-expect-error reject wide input in the returning overload
Bulk.insert(events, [{ id: 1, note: "extra" }], { ...budget, returning: { id: events.id } })
// @ts-expect-error upsert cannot fit even its input
Bulk.upsert(events, [{ id: 1, note: "extra" }], { ...budget, target: "id" })
// @ts-expect-error non-null JSON columns bind a JSON null
Bulk.insert(data, [{ id: 1, payload: null }], budget)
// @ts-expect-error two mandatory fields including a JSON document
Bulk.insertSink(data, budget)
// @ts-expect-error exact producer rows include their supplied optional fields
Stream.make({ id: 1, note: "extra" }).pipe(Bulk.insertStream(events, budget))

declare const dynamic: number
const small = Table.make("small", { id: Pg.Column.int2() })
const common = [{ id: 0 }, { id: 123 }, { id: -9999 }] as const
Pg.Executor.insertMany(small, [...common, { id: -32768 }, { id: 32767 }])
Pg.Executor.insertMany(other, [...common, { id: 9007199254740991 }])
// @ts-expect-error the final literal is outside int2 even after a widened row
Pg.Executor.insertMany(small, [...common, { id: dynamic }, { id: -32769 }])
// @ts-expect-error a short fractional value still needs an integer
Pg.Executor.insertMany(other, [...common, { id: 0.5 }])
// @ts-expect-error a long suffix of zeroes still contributes to the magnitude
Bulk.insert(other, [...common, { id: 1e20 }])
// @ts-expect-error the final decoded JSON value has the wrong type
Pg.Executor.insertMany(data, [{ id: 1, payload: true }, { id: 2, payload: "false" }])
declare const mixed: 0 | 1
declare const mixedOptions: { batchSize: 0 } | { transaction: "batch" }
declare const mixedLimits: { maxParameters: 65536 } | { batchSize: 10 }
declare const policies: { maxParameters: 1 } | { maxParameters: 2; checkRowWidth: true }
Bulk.insertSink(data, policies)
Bulk.insert(data, [{ id: 1, payload: null }], policies)
Pg.Executor.insertMany(data, [{ id: 1, payload: null }], policies)
Bulk.insertSink(events, { batchSize: dynamic, maxParameters: dynamic })
Bulk.insertStream(events, { batchSize: 9007199254740991, maxParameters: 65535 })
Pg.Executor.insertMany(events, [row], { maxParameters: dynamic })
// @ts-expect-error batch sizes must be positive
Bulk.insertStream(events, { batchSize: 0 })
// @ts-expect-error fractional batch sizes are invalid
Bulk.insertSink(events, { batchSize: 1.5 })
// @ts-expect-error batch sizes must be safe integers
Bulk.insertSink(events, { batchSize: 9007199254740992 })
// @ts-expect-error every member of the size union must be positive
Bulk.insertStream(events, { batchSize: mixed })
// @ts-expect-error missing fields in another branch cannot hide an invalid size
Bulk.insertSink(events, mixedOptions)
// @ts-expect-error the invalid protocol limit can be present in only one branch
Bulk.insertStream(events, mixedLimits)
// @ts-expect-error PostgreSQL cannot bind 65536 parameters
Bulk.insertSink(events, { maxParameters: 65536 })
// @ts-expect-error the same protocol limit applies to insertMany
Pg.Executor.insertMany(events, [row], { maxParameters: 65536 })
// @ts-expect-error insert supports only positive integer limits
Bulk.insert(events, [row], { maxParameters: -1 })
// @ts-expect-error upsert supports only positive integer limits
Bulk.upsert(events, [row], { target: "id", maxParameters: 0 })

const atomic = valid.pipe(Bulk.insertStream(events))
const batches = valid.pipe(Stream.run(Bulk.insertSink(events, { transaction: "batch", batchSize: 1 })))
type Atomic = Expect<Equal<Effect.Error<typeof atomic>, Bulk.InsertSinkError<"all">>>
type Batches = Expect<Equal<Effect.Error<typeof batches>, Bulk.InsertSinkError<"batch">>>
// @ts-expect-error batch commits cannot implement an all-or-nothing contract
const notAtomic: typeof atomic = batches

Statement.make({ revision: events.revision }, ({ revision }) => {
  // @ts-expect-error only the statement owner can bind this RETURNING input
  Bulk.insert(events, [row], { returning: { revision } })
  // @ts-expect-error bulk actions cannot capture an unbound statement input
  Bulk.upsert(events, [row], { target: "id", update: { revision } })
  return Query.select({ revision })
})
