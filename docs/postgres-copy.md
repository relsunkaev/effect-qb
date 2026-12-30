# Stream rows into PostgreSQL with COPY

Use `effect-qb/postgres/copy` when your PostgreSQL driver can open a
`COPY FROM STDIN` stream. The adapter derives the SQL and UTF-8 text data
from your table. You supply the connection and protocol through one Effect
sink. If you use `@effect/sql-pg` 4.1.5, use
[`Bulk.insertSink`](./bulk-and-aggregates.md#stream-inserts) for that client.
Its regular query interface cannot run COPY.

```ts
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Column, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Copy from "effect-qb/postgres/copy"

const readings = Table.make("readings", {
  id: Column.int().pipe(Pg.Column.identityAlways),
  sensor: Column.text(),
  details: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString })),
  note: Column.text().pipe(Column.nullable)
})

const ingest = <A, E, R>(driver: Copy.Driver<A, E, R>) =>
  Stream.make(
    { sensor: "north", details: { count: 42 }, note: "first\nreading" },
    { sensor: "south", details: { count: 0 }, note: null }
  ).pipe(
    Copy.insertStream(readings, {
      columns: ["sensor", "details", "note"],
      driver
    })
  )
```

Both rows use the same ordered columns. PostgreSQL assigns `id` and stores
`{"count":"42"}` for the first row. The newline remains part of the first
note. The second note is SQL `NULL`.

## Row contract

`Copy.insertStream` checks the inferred fields of each row type, including
extra fields present on only one member of a union. For sink composition,
use `Stream.run(Copy.into(readings, { columns, driver }))`. A standalone
sink accepts structurally compatible rows in TypeScript, so extra fields can
reach it. Both APIs reject those fields at runtime, even when a wider type
hid them from the compiler.

- Supply a nonempty tuple of unique writable table keys. Include every
  required insert field. Omit a defaulted column from the tuple to let
  PostgreSQL fill it for the entire stream.
- Supply every selected field on every row. Use `null` for nullable fields.
  Missing values, `undefined`, extra fields and invalid codec inputs fail
  with `CopyError`. Invalid rows include a zero-based `rowIndex` and the
  `column` when known. Invalid configuration fails before the driver opens.
- Table casing and column codecs apply. Scalar text, numbers, booleans,
  JSON/JSONB and `bytea` are supported. Column and datatype `toDriver`
  mappings must produce PostgreSQL-compatible scalar input. Native arrays,
  ranges, multiranges and composites are excluded.
- COPY uses the table's schema and casing. As with rendered inserts,
  `public` is unqualified. Keep the connection's search path consistent
  with your table definitions.

## Driver contract

A `Copy.Driver<A, E, R>` takes a SQL string and returns a
`Sink.Sink<A, Uint8Array, never, E, R>`. Each run builds a fresh sink.
Open a single connection in its scope and start COPY using that SQL.
Send every byte chunk in order, waiting for the driver to accept it before
pulling more. Each chunk contains whole, tab-separated rows with a trailing
newline. The adapter handles backslash escapes, the `\N` null marker and
hexadecimal bytea. Use `Stream.rechunk` upstream to control rows per chunk.

On successful input completion, send CopyDone and wait for PostgreSQL's
final status. On a failed or interrupted stream, abort COPY and restore
or discard the connection before releasing it. The driver owns transactions
and the success value. Source and driver errors propagate unchanged.
Neither helper opens a transaction, retries writes or participates
automatically in an executor transaction. Avoid reading from the same
connection while COPY is active.

The [integration test](../test/public/integration/postgres-copy.integration.ts)
uses `psql` inside the test container to run the protocol against a temporary
table. It checks stored values and a server-side constraint rejection.
