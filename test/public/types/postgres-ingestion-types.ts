import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const events = Table.make("ingest_events", {
  id: Column.int().pipe(Column.primaryKey),
  payload: Column.json(Schema.Struct({ count: Schema.NumberFromString }))
})

const write = Pg.Executor.insertMany(events, [{ id: 1, payload: { count: 42 } }])
const transaction = write.pipe(Pg.Executor.withTransaction({ isolationLevel: "serializable" }))
transaction.pipe(Effect.retry({ times: 2, while: (error) => error instanceof Pg.Errors.SerializationFailureError }))
transaction.pipe(Effect.catchTag("@postgres/transaction-rollback/serialization-failure", (error) => {
  const serializationFailure: Pg.Errors.SerializationFailureError = error
  return Effect.succeed(serializationFailure.condition)
}))
Pg.Executor.withTransaction(write, { isolationLevel: "repeatable read" })

// @ts-expect-error bulk rows use the table's decoded insert shape
Pg.Executor.insertMany(events, [{ id: 1, payload: { count: "42" } }])
// @ts-expect-error unknown columns cannot enter a bulk insert
Pg.Executor.insertMany(events, [{ id: 1, payload: { count: 42 }, missing: true }])
declare const mixedRows: readonly (
  | { id: 1; payload: { count: number } }
  | { id: 2; payload: { count: number }; missing: true }
)[]
// @ts-expect-error each member of a row union must exclude unknown columns
Pg.Executor.insertMany(events, mixedRows)
// @ts-expect-error PostgreSQL transaction isolation is an explicit set of names
Pg.Executor.withTransaction({ isolationLevel: "snapshot" })
