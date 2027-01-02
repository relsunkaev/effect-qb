# effect-qb

Build typed SQL queries for PostgreSQL, MySQL, and SQLite with Effect.
Table definitions carry schemas; query plans describe SQL; concrete executors
run those plans and decode the returned rows. This is a query builder, not an ORM.

## Install

```sh
bun add effect-qb effect
```

Requires stable Effect `>=4.0.0 <5.0.0`. Install from the default npm channel;
the old beta and RC artifacts are superseded.

## Start here

The [full guide](https://github.com/relsunkaev/effect-qb#readme) includes checked
examples and database-specific boundaries:

- [Run an in-memory database example](https://github.com/relsunkaev/effect-qb#quick-start).
- [Filter, group, join, and compose queries](https://github.com/relsunkaev/effect-qb#writing-queries).
- [Stream readings, apply corrections and calculate a median](https://github.com/relsunkaev/effect-qb/blob/main/docs/bulk-and-aggregates.md).
- [Compare compiler check times and type instantiations for joined queries](https://github.com/relsunkaev/effect-qb#query-inference-benchmark).
- [Execute, stream, and require one result](https://github.com/relsunkaev/effect-qb#executing-queries).
- [Compile a reusable statement and bind named inputs](https://github.com/relsunkaev/effect-qb#reusable-statements).
- [Inspect plans, derive result schemas and apply execution policies](https://github.com/relsunkaev/effect-qb/blob/main/docs/query-compilation.md).
- [Branch queries, paginate, and update stored JSON](https://github.com/relsunkaev/effect-qb#recipes).

Install the SQL client for your runtime separately. Rendering a plan needs no
database connection; executing one needs an Effect SQL client layer or a custom
driver. Node.js SQLite uses `@effect/sql-sqlite-node` and requires Node 22.16+.

## Entry points

Use the package root to group imports on one line.

```ts
import { Column, Query, Table } from "effect-qb"
import { Renderer } from "effect-qb/postgres"
```

For smaller bundles in esbuild and Bun, import each module directly.
The same calls, such as `Query.select(...)` and `Renderer.make()`, work with either style.

```ts
import * as Column from "effect-qb/column"
import * as Query from "effect-qb/query"
import * as Table from "effect-qb/table"
import * as Renderer from "effect-qb/postgres/renderer"
```

You can also import individual functions, such as `import { select } from "effect-qb/query"`.
Use a lowercase path with hyphens for each namespace, such as
`effect-qb/primary-key` for `PrimaryKey` and `effect-qb/mysql/errors` for MySQL's `Errors`.
The dialect paths contain the same extensions as their dialect namespaces.
For portable queries, use `effect-qb/query`.

You can mix styles. To help bundlers drop unused exports, use direct imports
consistently for a given module and access its members by name. Passing the
whole namespace to another function can keep all its exports.

**Common entry points**

- `effect-qb`
- `effect-qb/query`
- `effect-qb/aggregate`
- [`effect-qb/relations`](https://github.com/relsunkaev/effect-qb/blob/main/docs/relations.md)
- [`effect-qb/lint`](https://github.com/relsunkaev/effect-qb/blob/main/docs/query-lint.md)
- [`effect-qb/testing`](https://github.com/relsunkaev/effect-qb/blob/main/docs/driver-conformance.md)
- `effect-qb/selection`
- `effect-qb/errors`
- `effect-qb/postgres/json-schema`
- `effect-qb/statement`
- `effect-qb/inspection`
- `effect-qb/postgres`
- `effect-qb/mysql`
- `effect-qb/sqlite`
- `effect-qb/postgres/aggregate`
- `effect-qb/postgres/bulk`
- [`effect-qb/postgres/copy`](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-copy.md)
- [`effect-qb/postgres/citext`](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-citext.md)
- [`effect-qb/postgres/vector`](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-vector.md)
- [`effect-qb/postgres/full-text`](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-full-text.md)
- [`effect-qb/postgres/postgis`](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-postgis.md)
- [`effect-qb/postgres/ltree`](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-ltree.md)
- [`effect-qb/postgres/hstore`](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-hstore.md)
- `effect-qb/postgres/metadata`
- `effect-qb/postgres/trigram`

Use Effect’s `Struct.pick`, `Struct.omit` and `Struct.renameKeys` on
`table.columns`. [Optional groups](https://github.com/relsunkaev/effect-qb#column-selection-and-optional-groups)
distinguish a missing joined row from a present row with nullable fields.
[JSON Schema diagnostics](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-json-schema.md)
show where an encoded PostgreSQL check needs application validation.

`effect-qb/postgres/metadata` exposes normalized tables, enums, domains,
sequences and views for `effectdb`. The optional trigram module shows how to
[define SQL extensions](https://github.com/relsunkaev/effect-qb/blob/main/docs/postgres-extensions.md).

Use the root modules from `effect-qb` for portable query plans that should render through the built-in SQL renderers.

## Row decode diagnostics

Use `Executor.formatRowDecodeError(error)` when logging a `RowDecodeError`.
It reports dialect, failure stage, and projection path, omitting values, SQL,
causes, and custom schema messages. Projection identifiers are not redacted.
This formatter is available from the root and all dialect Executor modules.

For local debugging, `Executor.make({ reportInput: true })` on a dialect
executor enables Effect Schema's rejected-input reporting. To display raw rows,
query parameters, and detailed schema errors, explicitly call
`Executor.formatRowDecodeError(error, { reportInput: true })`.
Do not send this verbose output to shared logs.

The original error still retains `raw`, `normalized`, `query`, and `cause` for
compatibility. Logging the error object directly is **not** safe, even when
schema input reporting is disabled.

## Runtime bundles

The package includes TypeScript sources and separate JavaScript source maps.
Run Node with `--enable-source-maps` to see TypeScript locations in stack traces.

Published JavaScript preserves ESM module boundaries and has no import-time
registration side effects. Bundlers such as esbuild can remove unused exports:
column-only imports omit renderers, renderer-only imports omit error catalogs,
and PostgreSQL runtime imports omit schema parsing. Explicit schema parsing
still includes `pgsql-ast-parser`; MySQL executors retain the catalog required
by their normalized error contract. No runtime-only entrypoint is needed.

## Transaction errors and retries

Opt into `withNormalizedTransaction` on the dialect executor to handle setup,
statement, commit and rollback failures with the same
[typed predicates](https://github.com/relsunkaev/effect-qb/blob/main/docs/database-errors.md).
Retry a complete transaction only when the work is safe to repeat.

```ts
import * as Effect from "effect/Effect"
import * as Errors from "effect-qb/errors"
import * as Pg from "effect-qb/postgres"

work.pipe(
  Pg.Executor.withNormalizedTransaction({ isolationLevel: "serializable" }),
  Effect.retry({
    times: 3,
    while: Errors.isSerializationFailure
  })
)
```

MySQL executor queries report InnoDB deadlocks as `@mysql/server/lock-deadlock`.
SQLite executor queries report `@sqlite/sqlite_busy` for lock contention and
`@sqlite/sqlite_busy_snapshot` for stale WAL snapshots when the driver supplies
the result code. With the default `withTransaction`, MySQL and SQLite report
`BEGIN` and `COMMIT` failures through the underlying Effect SQL client.

## PostgreSQL bulk writes

Use `Pg.Executor.insertMany(table, rows)` to split typed rows into statements
under PostgreSQL's bind parameter limit. Batches execute in order inside one
transaction. Omitted fields keep their database defaults. Use
`{ maxParameters: 10000 }` as the third argument for a smaller budget.

For an Effect stream, use `source.pipe(Pg.Bulk.insertStream(table, { batchSize: 1_000 }))`.
This coordinates concurrent producers that also use PostgreSQL. The default
transaction covers the whole stream. Choose `transaction: "batch"` when
earlier batches may stay committed after a failure.

For arrays, `Pg.Bulk.insert` and `Pg.Bulk.upsert` support a typed `returning`
selection. Match returned rows by key because skipped conflicts return no row.
See [bulk writes and aggregates](https://github.com/relsunkaev/effect-qb/blob/main/docs/bulk-and-aggregates.md)
for sink composition, conflict keys and a report built with `Aggregate.filter`,
`Aggregate.orderBy` and `Pg.Function.jsonbAgg`.
