# Query compilation

Choose the boundary that matches the task. A plan describes a SQL statement
and its result type. A compiled statement fixes a dialect, SQL text, input
encoders and a projection. A bound query holds one call's driver parameters.
Only an executor needs a connection.

## Build once and bind many times

```ts
import { Analysis, Column, Executor, Projection, Query, Statement, Table } from "effect-qb"
import * as Inspection from "effect-qb/inspection"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

const products = Table.make("products", {
  sku: Column.text().pipe(Column.primaryKey),
  details: Column.json(Schema.Struct({ stock: Schema.NumberFromString }))
})

const bySku = Statement.make({ sku: products.sku }, ({ sku }) =>
  Query.select({ sku: products.sku, details: products.details }).pipe(
    Query.from(products),
    Query.where(Query.eq(products.sku, sku))
  )
)

const lookup = Pg.Compiler.compile(bySku)
const a = lookup.bind({ sku: "a" })
const b = lookup.bind({ sku: "b" })
const executor = Pg.Executor.make()
const one = executor.execute(a)
const two = executor.prepare(lookup).execute({ sku: "b" })
```

The callback runs once. Values always go through the column codec. A
parameter is a SQL expression, so it cannot stand for a column name or a
clause. Build a separate plan when the SQL shape must change. Reusing a
parameter in several expressions still takes one input property. Missing,
unexpected and invalid inputs fail binding. Unused parameters fail compilation.

The synchronous methods throw on error. Use `Pg.Compiler.compileEffect(bySku)`
and `lookup.bindEffect(input)` for typed failures. You can also pass the statement
directly to `executor.prepare` for lazy compilation. An ordinary fixed plan
uses `prepare(plan).execute` with no argument. These APIs leave server-side
preparation and connection management to the driver. Configure driver value
mappings on the renderer that compiles the SQL. The executor's
`valueMappings` option configures its default renderer. An explicit renderer
or a precompiled statement retains its own mappings in both directions.
Passing both an explicit renderer and separate mappings is an error.

The compiler assigns parameter positions after assembling the SQL, including
CTEs. This keeps anonymous placeholders in SQL order. The same numbered
PostgreSQL placeholder can appear multiple times. Raw SQL, bound parameters
and driver errors can contain application data. Avoid logging them.

## Inspect without executing

```ts
type Engines = Query.DialectsOf<typeof bySku.plan>
type Syntax = Query.RequirementsOf<typeof bySku.plan>

const info = Query.analyze(bySku.plan)
const reused = lookup.analysis === a.analysis // true
const fields = Analysis.projections(bySku.plan)
const sources = new Set<string>()
Query.visit(bySku.plan, { table: ({ physicalName }) => { sources.add(physicalName) } })
```

The visitor follows derived sources, CTEs, expressions and nested statements.
A scope identifies a statement during that traversal. Use `tables` to
distinguish logical names, aliases and physical names. `parameters` counts
logical occurrences and can differ from `lookup.parameterCount`, the final
number of driver values. Compiled statements and their bound calls share
an immutable analysis. Execution policies run on every call.

`info.deterministicOrdering` is a conservative check. It recognizes a
single table ordered by plain columns including its full, immediate primary
key. A result of `false` means the analyzer cannot prove a total order.
Joins, grouping, set operations and computed order expressions need separate
reasoning.

Read and write capabilities describe what a query does. Requirements
describe syntax such as `returning` or `rowLocking`. The type checker keeps
possible requirements of dynamic branches, while analysis reports the chosen
branch. The renderer checks engine support again for untyped callers.
`effect-qb/query` also exposes the builders as direct named imports.

## Refer to a recursive query

Give `Query.withRecursive` an initial selection, a name and a function that
builds the next step. The callback receives the current result as a typed
source. The compiler combines the two selections with `UNION ALL`. Keep the
reference inside the step and supply a stopping condition.

```ts
import { Function as F } from "effect-qb"

const sequence = Query.withRecursive(Query.select({ n: Query.literal(1) }), "seq", self =>
  Query.select({ n: F.add(self.n, 1) }).pipe(
    Query.from(self),
    Query.where(Query.lt(self.n, 3))
  )
)
const numbers = Query.select({ n: sequence.n }).pipe(
  Query.from(sequence),
  Query.orderBy(sequence.n)
)
```

This query returns 1, 2 and 3 on PostgreSQL, MySQL and SQLite.

## Reuse a result schema

```ts
const rowSchema = Query.resultSchema(bySku.plan)
const valid = Schema.is(rowSchema)({ sku: "a", details: { stock: 12 } })
const projection = Projection.compile(bySku.plan)
const columns = projection.columns
const metadata = projection.metadata
const details = Projection.describe(products.details)
```

The schema describes a **decoded** row. Whole JSON columns retain their Effect
transforms, so stock is a number here. Selecting a JSON path returns the stored
shape. Validation of a decoded row does not decode it a second time.
If a database collation considers `Open` equal to `open`, an equality
predicate can produce rows outside an inferred literal type. The decoder
reports a `RowDecodeError` for these rows. Use a comparison with matching
case sensitivity when relying on literal narrowing.

Key and path existence checks return SQL `NULL` for a SQL `NULL` document.
An absent key in a present document returns `false`. For mutations, a lone
boolean flag in `Json.set(value, { createMissing: false })` or
`Json.insert(value, { insertAfter: true })` configures a piped operation.
To store the flag object itself, use an explicit destination, for example
`Json.set(doc, Json.key("options"), { createMissing: false })`.

For a custom driver, `projection.decode(bound, flatRow, options)` and
`projection.decodeRows(bound, flatRows, options)` take the current rendered
layout and invocation. Built-in executors already handle this step.
Per-plan metadata includes aliases, nested paths, codecs, origins and
nullability. Use `Projection.describe(expression)` for an individual
expression. Its SQL requirements and extensions include nested operations.
Invocation parameters and stream offsets belong to individual
runs. A stream can fail after earlier rows have been delivered.

Some native driver types need a mapping at the result boundary. For example,
with `@effect/sql-pg` use
`Pg.Executor.make({ valueMappings: { bit: { selectSql: sql => "(" + sql + ")::text" } } })`
to read PostgreSQL `bit` as a string while keeping the original SQL type in
predicates and calculations.

## Choose a client and a driver contract

`Pg.Executor.make()` uses the ambient SQL client. To require a specific
dialect in the Effect environment, build the executor with `fromClient()`.
Provide `clientLayer()` over your SQL client layer. It checks the compiler
dialect and, for PostgreSQL and MySQL, the supported `pg` or `mysql2` driver.
A mismatch fails with `ClientMismatch` before the query runs.

```ts
import * as Effect from "effect/Effect"

const checked = Pg.Executor.fromClient().pipe(Executor.preciseErrors)
const findSku = checked.prepare(bySku).execute({ sku: "a" })
const onPostgres = findSku.pipe(Effect.provide(Pg.Executor.clientLayer()))
```

`preciseErrors` keeps driver and policy failures. A missing input here names
`sku`. A row decoding error identifies the failing projection path. Untyped
callers can pass unexpected keys, so that error still carries a string.

`executor.streaming` describes the driver. The checked PostgreSQL and MySQL
clients deliver rows incrementally. SQLite and execute-only callbacks buffer
them. A custom driver can declare `cursor` or `incremental` on its handlers.
Treat `driver` as unknown. A scoped PostgreSQL transaction with cursor support
reports `transaction-cursor`. Consume it inside the callback.

`executeResult` only exposes metadata supported by the driver and statement.
Built-in PostgreSQL and MySQL mutations can report `affectedRows`. MySQL
inserts may also report `insertId`. A returned row and a count are independent.

For typed mappings, use the dialect's `valueMappings` helper. Decoders return
the stored representation and encoders receive that representation. For
families with multiple representations, put decoders on individual kinds.

```ts
const rawText = Pg.Executor.valueMappings({
  text: { fromDriver: input => String(input), toDriver: value => value.trim() }
})
const mapped = Pg.Executor.make({ valueMappings: rawText })
```

With `driverMode: "normalized"`, pass `"normalized"` as the helper's second
argument. The driver already returns stored values, so only encoding and SQL
overrides are available.

## Opt into execution policies

```ts
const target = {
  dialect: "postgres", serverVersion: [16], extensions: ["pg_trgm"]
} as const

const problems = Inspection.check(info, target)
const events: Executor.ExecutionEvent[] = []
const reader = executor.pipe(
  Executor.readOnly,
  Executor.withPolicy(Inspection.allows(target), "deployment"),
  Executor.withObserver(event => events.push(event)),
  Executor.withTracing()
)
const result = reader.prepare(bySku).execute({ sku: "a" })
const writer = executor.pipe(Executor.requireMutationFilter)
```

Policies run before contacting the driver for each execution, including
prepared queries and stream subscriptions. Rejection fails with
`QueryPolicyError`. Observers receive stage names and counts without SQL,
parameter values or row contents. A tracing span covers each execution.

`readOnly` rejects known writes, transaction control, row locks and opaque SQL.
`requireMutationFilter` guards UPDATE, DELETE and TRUNCATE, including nested
statements. The type checker rejects missing filters and known unconditional
writes. Runtime analysis also checks dynamically constructed predicates. For an
intentional full-table write, mark that statement with `Query.allowAllRows`.

```ts
const purge = Query.delete(products)
// @ts-expect-error The DELETE lacks a filter or explicit full-table intent.
const blocked = writer.execute(purge)
const approved = writer.execute(purge.pipe(Query.allowAllRows))
```

The original plan stays guarded. The marker changes no SQL, so any existing
filter still applies. Each nested write needs its own approval. Read-only
and custom policies still run, and `Query.analyze` keeps the approved write in
`unboundedMutations` with `allowAllRows: true`.

A predicate can still match every row. Custom routines and SQL fragments can
conceal behavior. Use database permissions for enforcement.

## Check a deployment

An optional target describes a known deployment. Omitted settings are
unchecked. `extensions: []` explicitly reports every required extension as
missing. The checker uses caller-supplied facts and never probes the database.
`disabledFeatures` can exclude individual operations even on a compatible
server. Only the version thresholds below are modeled. Driver options,
server configuration, data types and arbitrary SQL can impose further limits.

| Engine | Feature | Minimum version |
| --- | --- | --- |
| PostgreSQL | MERGE | [15](https://www.postgresql.org/docs/15/release-15.html) |
| MySQL | LATERAL | [8.0.14](https://dev.mysql.com/doc/refman/8.0/en/lateral-derived-tables.html) |
| MySQL | INTERSECT and EXCEPT | [8.0.31](https://dev.mysql.com/doc/refman/8.0/en/set-operations.html) |
| SQLite | UPDATE FROM | [3.33](https://www.sqlite.org/releaselog/3_33_0.html) |
| SQLite | RETURNING | [3.35](https://www.sqlite.org/releaselog/3_35_0.html) |
| SQLite | RIGHT and FULL JOIN | [3.39](https://www.sqlite.org/releaselog/3_39_0.html) |

## Implementation boundaries

The query tree remains the source for analysis and dialect rendering.
A separate text parser would lose expression identities, source scopes and
codecs. The common traversal and feature matrix let renderers, policies and
tooling share those facts. Dialects own SQL syntax and driver adaptations.
The query builder has no dependency on the migration CLI. PostgreSQL object
discovery, snapshots, planning and replay live in
[effect-db](../packages/database/README.md).

See the [foundation acceptance criteria](foundations.md) for the release checks.
When adding a feature, include a representative public call and independent
expected results in the [conformance suite](../test/public/conformance/).
Check its inferred output, unsupported calls, rendered SQL, driver result and
decoded row. Use `bun run test:types`, `bun run test:integration` and
`bun run test:budgets` to exercise these boundaries.
