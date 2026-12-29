# Bulk writes and aggregates

Suppose sensors send readings in a stream and occasionally send corrections.
Use a PostgreSQL sink for the stream, an upsert for corrections and an ordered
aggregate for the report. Each operation works on its own. The examples share
a table and assume an Effect PostgreSQL client is provided when you run them.

```ts
import * as Stream from "effect/Stream"
import { Column, Query, Table } from "effect-qb"
import * as Aggregate from "effect-qb/aggregate"
import * as Pg from "effect-qb/postgres"
import * as Bulk from "effect-qb/postgres/bulk"
import { arrayAgg, jsonbAgg, percentileCont } from "effect-qb/postgres/aggregate"

const readings = Table.make("readings", {
  id: Column.int().pipe(Column.primaryKey),
  sensor: Column.text(),
  value: Column.int()
})
type Reading = Table.InsertOf<typeof readings>
```

The same functions are available through `Aggregate` from `effect-qb`,
`Pg.Bulk` and `Pg.Function`.

## Stream inserts

```ts
const ingest = (source: Stream.Stream<Reading>) =>
  source.pipe(Stream.run(Bulk.insertSink(readings, { batchSize: 1_000 })))
```

The sink waits for each batch to finish before writing the next. It buffers
up to `batchSize` rows (default 1,000) in addition to the current upstream
chunk. A successful end flushes the last partial batch. A failed stream
discards that partial batch and preserves the upstream error.

- The default `transaction: "all"` keeps one transaction open for the stream.
  Failure or interruption rolls it back. Use this for a finite import.
- With `transaction: "batch"`, previous successful batches can stay committed
  if a later batch fails. Inside an existing transaction each batch uses a
  savepoint, so the outer transaction still decides whether to commit.

For a PostgreSQL source, pipe `Pg.Executor.make().stream(query)` into the
sink. Within a transaction, the executor reads pages through a PostgreSQL
cursor so each batch can write on the same connection.
When the source opens outside the write transaction, it holds a pool
connection and each write needs another one. This can happen with per-batch
writes or a buffered source that starts before the sink. To share a single
connection, wrap the entire `Stream.run` in `Pg.Executor.withTransaction`.
Avoid using a raw `SqlClient` statement's
`.stream` on the sink's transaction. The driver can hold that connection
until the stream closes, leaving the sink waiting for its own write.

A `BulkBatchError` gives the zero-based `batchIndex`, the first input
`rowIndex`, the `rowCount` and the underlying `cause`. Check the cause with
[the database error helpers](database-errors.md). A batch can span multiple
SQL statements. The parameter budget applies to each statement separately.

## Apply corrections

```ts
const correct = (rows: readonly Reading[]) =>
  Bulk.upsert(readings, rows, {
    target: ["id"],
    update: { value: Query.excluded(readings.value) },
    returning: { id: readings.id, value: readings.value }
  })
```

Use `Bulk.insert(readings, rows, { returning: ... })` when any conflict should
fail. Both array operations run atomically. They preserve omitted defaults,
encode column values and split statements at 65,535 bound parameters,
including parameters in the update and selection. Set `maxParameters` to
use a smaller limit. Omit `returning` for a write that returns `void`.

Choose a non-deferrable primary key or unique constraint, or an unconditional
unique index. For a composite key, supply every column once. `Pg.Index.key`
and `Pg.Index.keys` replace the original columns. If you define the index
outside the table's pipe, type the first selector, for example
`Index.make((t: typeof readings) => t.id)`, so TypeScript knows its columns.

Omitting `update` skips conflicts. Only written rows appear in `returning`, so match
them by key. Resolve repeated keys in the input before updating. PostgreSQL
can reject two updates to the same row in one statement.

## Summarize readings

```ts
const byId = Aggregate.orderBy(readings.id)
const positive = Aggregate.filter(Query.gt(readings.value, 0))

const report = Query.select({
  sensors: Query.count(readings.sensor).pipe(Aggregate.distinct),
  ids: arrayAgg(readings.id).pipe(byId),
  values: Query.coalesce(
    jsonbAgg(readings.value).pipe(positive, byId),
    Pg.Jsonb.buildArray()
  ),
  median: percentileCont(0.5, readings.value).pipe(positive)
}).pipe(Query.from(readings))

const run = Pg.Executor.make().execute(report)
```

For values `-1, 2, 5` in ID order, the report includes all three IDs,
`[2, 5]` for `values` and `3.5` for the median. Filtering one aggregate
leaves the other aggregates' inputs alone. On empty input `count` returns
`"0"`, `ids` and `median` are SQL NULL, and the explicit `coalesce` returns
`[]` for `values`.

| Operation | PostgreSQL | SQLite | MySQL |
| --- | --- | --- | --- |
| `Aggregate.distinct` | Yes | Yes | Yes |
| `Aggregate.filter(predicate)` | Yes | 3.30+ | No |
| `Aggregate.orderBy(column, "desc")` inside the call | Yes | 3.44+ | No |
| `percentileCont(fraction, value, direction?)` | Yes | No | No |

Append sort keys by piping additional `orderBy` calls. With `distinct`,
order by argument columns whose SQL representation stays the same. For
example, a bigint converted to JSON text would sort lexically. Use a
subquery to deduplicate first when the sort key needs a different expression.
A filtered ordinary aggregate can be used with `Query.over`. Local ordering,
`distinct` and ordered-set calls cannot be combined with `over`.

PostgreSQL's `arrayAgg` decodes each scalar with its column codec. `jsonAgg`,
`jsonbAgg`, `jsonObjectAgg` and `jsonbObjectAgg` return stored JSON values.
A number encoded as a string stays a string in JSON. Arrays retain null
elements, including unmatched rows from a left join. For object aggregates,
keep keys non-null by filtering out unmatched rows with
`Aggregate.filter(Query.isNotNull(child.id))`. `stringAgg(value, ", ")`
joins non-null text values. All six return SQL NULL when no rows qualify.
