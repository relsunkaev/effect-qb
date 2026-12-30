import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import { Column, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Copy from "effect-qb/postgres/copy"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const events = Table.make("events", {
  id: Column.int().pipe(Pg.Column.identityAlways, Column.primaryKey),
  data: Pg.Column.jsonb(Schema.Struct({ n: Schema.NumberFromString })),
  note: Column.text().pipe(Column.nullable),
  revision: Column.int().pipe(Column.default(Query.literal(1))),
  computed: Column.int().pipe(Column.generated(Query.literal(1)))
})
interface Connection { readonly connection: unique symbol }
interface DriverError { readonly _tag: "DriverError" }
declare const driver: Copy.Driver<number, DriverError, Connection>
const into = Copy.into(events, { columns: ["data", "note"], driver })
const stream = Stream.make({ data: { n: 42 }, note: null }, { data: { n: 7 }, note: "ok" })
const write = stream.pipe(Stream.concat(Stream.fail("source" as const)), Stream.run(into))
type Result = Expect<Equal<Effect.Success<typeof write>, number>>
type Failures = Expect<Equal<Effect.Error<typeof write>, Copy.CopyError | DriverError | "source">>
type Requirements = Expect<Equal<Effect.Services<typeof write>, Connection>>

const insert = Copy.insertStream(events, { columns: ["data", "note"], driver })
const copied = stream.pipe(Stream.concat(Stream.fail("source" as const)), insert)
type Copied = Expect<Equal<typeof copied, typeof write>>
interface Source { readonly source: unique symbol }
declare const source: Stream.Stream<Copy.CopyRow<typeof events, "data" | "note">, never, Source>
const fromService = source.pipe(insert)
type Both = Expect<Equal<Effect.Services<typeof fromService>, Connection | Source>>
const sample = { data: { n: 1 }, note: null }
const misspelled = { ...sample, typo: true }
// @ts-expect-error unknown keys are caught when inferring a literal stream inline
Stream.make({ ...sample, typo: true }).pipe(Copy.insertStream(events, { columns: ["data", "note"], driver }))
// @ts-expect-error variables with extra fields
Stream.make(misspelled).pipe(insert)
// @ts-expect-error an extra field in only one union member
Stream.make(sample, misspelled).pipe(insert)
// @ts-expect-error all selected fields are required
Stream.make({ data: { n: 1 } }).pipe(insert)
// @ts-expect-error unselected fields are excluded even if the table has them
Stream.make({ ...sample, revision: 2 }).pipe(insert)
// @ts-expect-error encoded JSON instead of the application input
Stream.make({ data: { n: "1" }, note: null }).pipe(insert)
// @ts-expect-error the stream helper shares the column checks
Copy.insertStream(events, { columns: ["data", "bogus"], driver })

// @ts-expect-error a nullable column selected for COPY must be present in every row
Stream.make({ data: { n: 1 } }).pipe(Stream.run(into))
// @ts-expect-error COPY receives application values before encoding
Stream.make({ data: { n: "1" }, note: null }).pipe(Stream.run(into))
// @ts-expect-error the driver cannot accept a column omitted from the statement
Stream.make({ data: { n: 1 }, note: null, revision: 2 }).pipe(Stream.run(into))
// @ts-expect-error generated values cannot be supplied in a row
Stream.make({ data: { n: 1 }, note: null, computed: 1 }).pipe(Stream.run(into))
// @ts-expect-error empty column list
Copy.into(events, { columns: [], driver })
// @ts-expect-error target needs the data column
Copy.into(events, { columns: ["note"], driver })
// @ts-expect-error generated columns are read-only
Copy.into(events, { columns: ["data", "computed"], driver })
// @ts-expect-error identity always is read-only
Copy.into(events, { columns: ["data", "id"], driver })
// @ts-expect-error unknown column
Copy.into(events, { columns: ["data", "typo"], driver })
// @ts-expect-error duplicate field
Copy.into(events, { columns: ["data", "note", "data"], driver })
declare const field: "data" | "note"
// @ts-expect-error dynamic keys cannot prove all required fields were supplied
Copy.into(events, { columns: [field], driver })
// @ts-expect-error a text sink cannot handle COPY bytes
Copy.into(events, { columns: ["data"], driver: () => Sink.collect<string>() })

const mysql = Table.make("mysql", { n: My.Column.custom(Schema.Number, My.Type.tinyint()) })
// @ts-expect-error a MySQL table cannot be a PostgreSQL COPY target
Copy.into(mysql, { columns: ["n"], driver })
const arrays = Table.make("arrays", { tags: Column.int().pipe(Pg.Column.array()) })
// @ts-expect-error PostgreSQL arrays need a separate text format
Copy.into(arrays, { columns: ["tags"], driver })
const alias = Table.alias(events, "others")
// @ts-expect-error COPY uses the physical table
Copy.into(alias, { columns: ["data"], driver })
const view = Pg.View.make("event_data", Query.select({ data: events.data }).pipe(Query.from(events)))
// @ts-expect-error views are read-only
Copy.into(view, { columns: ["data"], driver })
const logs = Table.make("logs", { message: Column.text(), toString: Column.text().pipe(Column.nullable) })
const sink = Copy.into(logs, { columns: ["message"], driver: () => Sink.collect<Uint8Array>() })
Stream.make({ message: "saved" }).pipe(Stream.run(sink))
// @ts-expect-error an omitted method-shaped field cannot be supplied
Stream.make({ message: "saved", toString: "unexpected" }).pipe(Stream.run(sink))
const method = Copy.into(logs, { columns: ["message", "toString"], driver })
Stream.make({ message: "saved", toString: null }).pipe(Stream.run(method))
// @ts-expect-error an inherited method is not a SQL value
Stream.make({ message: "saved" }).pipe(Stream.run(method))
Stream.make({ message: "saved" }).pipe(Copy.insertStream(logs, { columns: ["message"], driver }))
// @ts-expect-error a table with a method-shaped field still rejects extra keys
Stream.make({ message: "saved", typo: true }).pipe(Copy.insertStream(logs, { columns: ["message"], driver }))
