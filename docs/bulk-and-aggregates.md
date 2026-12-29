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

Pass the stream directly to `Bulk.insertStream` so TypeScript can check
the column names in every row, even when only one row has a typo.

```ts
const ingest = Bulk.insertStream(readings, { batchSize: 1_000 })
const source = Stream.make({ id: 1, sensor: "north", value: 7 })
const write = source.pipe(ingest)
```

Keep the inferred row type. Widening it to `Stream.Stream<Reading>` first
can hide extra keys. The runtime still rejects unknown columns.

If you need to compose a sink, use `Bulk.insertSink` directly. Effect's
`Stream.run` checks the required row shape but allows extra keys.

```ts
const sink = Bulk.insertSink(readings, { batchSize: 1_000 })
const writeWithSink = source.pipe(Stream.run(sink))
```

The sink waits for each batch to finish before writing the next. Normally it buffers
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

When a concurrent source runs PostgreSQL statements or starts transactions,
use `source.pipe(Bulk.insertStream(readings, { batchSize: 1_000 }))`.
It runs the same sink and identifies the producer before `Stream.buffer` or
a concurrent `Stream.mapEffect` starts. With a bare sink, an eager producer
can start a timeout or parallel child before the sink sees it. Effect 4.0
also hides some detached producers. If the sink can’t tell which worker
owns a statement on the shared transaction, the statement fails with a
driver error that points to `Bulk.insertStream`. An independent executor
statement sharing that transaction waits for its own savepoint when
ownership is known. Avoid making a producer wait for such a statement
while it holds the connection.

Concurrent workers can outlive the batch in which they start. Inside a
transaction, their built-in PostgreSQL executor statements use a savepoint
so an early stop can cancel a discarded statement without aborting the batch.
Use `Pg.Executor.withTransaction` or `Pg.Executor.withNormalizedTransaction`
for transactions inside a producer. A raw `SqlClient.withTransaction` bypasses
the sink’s coordination and can outlive the batch that started it.

If a concurrent producer holds a savepoint when a batch fills, the sink can
read ahead by one cursor page (512 rows) plus the chunk crossing that boundary.
This lets it see an early end such as `Stream.take` and roll back discarded
work before writing. Beyond that window it waits for the producer to finish.
Put `take` before concurrent work whenever possible and give potentially
blocking producers a timeout.

Avoid using a raw `SqlClient` statement's
`.stream` on the sink's transaction. The driver can hold that connection
until the stream closes, leaving the sink waiting for its own write.

`Stream.buffer` can start another page before a downstream `Stream.take`
finishes. A successful early stop waits for an in-flight page because
cancelling it would abort the PostgreSQL transaction. Server timeouts still
apply to prefetched pages. Put `Stream.take` before `Stream.buffer` to avoid
fetching extra pages, or use `Query.limit` to bound the query itself.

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

`Query.values`, `Query.unnest` and `returning` discover columns from record
keys, including non-enumerable fields and inherited getters. A proxy must
expose every column through `ownKeys`. For inserts with omitted columns,
keep the proxy readable until `Query.from` attaches the source to the insert.
Only then can the builder check which destination keys are missing. If it
cannot distinguish an omitted column from a hidden value, the insert fails
before SQL execution. You can revoke the proxy after building the plan.

For `Table.Class` conflict updates using `Query.excluded`, give TypeScript
the schema and table name, as in `Table.Class<Orders, "public", "orders">("orders")`.
This lets it check the incoming column against the target. Use `.columns` for
fields that share a class property. For example, `Orders.name` is the class name
and `Query.excluded(Orders.columns.name)` reads the incoming SQL value.

Keep the result of `Query.as` or `Query.with` and use its own columns in the
query. Give a nested source a different alias when referencing an outer
column. TypeScript can catch incompatible projections, but two sources can
have identical types. The renderer also checks which source created the column.

Choose a non-deferrable primary key or unique constraint, or an unconditional
unique index. For a composite key, supply every column once. `Pg.Index.key`
and `Pg.Index.keys` replace the original columns. When chaining modifiers
on an index or constraint, type the first selector, for example
`Index.make((t: typeof readings) => t.id).pipe(Pg.Index.uniqueIndex)`.
This lets TypeScript identify the original key. If a deferrable key is
ambiguous, the conflict check rejects targets that could overlap it.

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
