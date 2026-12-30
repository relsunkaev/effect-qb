# Changelog

All notable changes to this project are documented here.

## Unreleased

- `effect-qb` now infers the updated values in `RETURNING`, includes unmatched rows after right and full joins, and checks JSON edits against the stored document shape. String comparisons narrow to exact literals only when the column declares `Column.exactStringEquality`. Use it only when the database and codec preserve exact equality.
- Type checking now catches incompatible query sources, set operations, window frames, writes, statement inputs and schema constraints earlier. The [query guarantees guide](docs/query-guarantees.md) explains how to opt into stricter checks for scalar results, joins, pagination, returned values and transaction scope.
- Conditional tuple spreads in PostgreSQL schema tables and table pipes preserve key inference and dialect requirements across chained calls.
- TypeScript and SQL rendering reject composite foreign keys that reference multiple tables or schemas. Aliases of one table still work. For class targets, give the schema and table names explicitly, as in `Table.Class<Users, "public", "users">("users")`. `effectdb pull` emits these names automatically.
- `effectdb pull` preserves deferrable foreign keys in inferred table types, including circular references and columns named `pipe`, `columns` or `schemas`.
- PostgreSQL schema tables now infer selectors after the second option. Later primary keys stay read-only in updates, unique keys remain available to upserts, and TypeScript checks foreign key selectors and column counts.
- `effectdb pull` now generates `PrimaryKey.make(t => t.id, PrimaryKey.named("people_pk"))` so named and deferred keys typecheck alongside nullable fields. Use this form in existing schemas or give a nested selector an explicit table type. TypeScript now rejects untyped nested named keys that could leave key columns writable.

## 0.30.1 - 2026-12-30

### Debugging and packaging

- Both packages include source maps and the original TypeScript files. Run Node with `--enable-source-maps` to see TypeScript locations in stack traces.
- `effect-db` now preserves individual ES modules, so application bundlers can remove unused code. All public imports stay the same. Only the `effectdb` CLI is bundled and minified.
- Install matching versions with `bun add effect-qb@0.30.1 effect-db@0.30.1`. Applications that only use the query builder can install `effect-qb` alone.

### Fixes

- Exporting a value inferred from `Query.column(...)` now preserves its column name through TypeScript declaration emit.
- `effectdb pull` avoids duplicate imports when a schema already uses names such as `Pg`, `Column` or `ForeignKey`. Repeated pulls reuse the generated aliases.

## 0.30.0 - 2026-12-30

### Upgrading effect-db

- **Node.js 22.12 or later is required for effect-db.** Keep platform-specific optional dependencies enabled. The CLI uses the native Oxc parser for schema discovery and source edits and no longer loads the TypeScript compiler.
- Both packages remain on Effect 4. Install matching versions of `effect-db` and `effect-qb`.

### PostgreSQL extensions and schema discovery

- Import [citext, pgvector, full-text search, PostGIS, ltree and hstore](https://github.com/relsunkaev/effect-qb/blob/v0.30.0/docs/postgres-extensions.md) independently. Each module provides typed columns, expressions and result decoding.
- `effectdb pull` generates only the extension imports each file needs. It checks type ownership, preserves aliases, and handles quoted installation schemas, defaults, arrays, domains and vector indexes. Existing migrations still own extension installation.
- Pull preserves optional schema calls and foreign key assignments, avoids collisions with existing declarations and reports parse errors before planning changes.

### Optional query tools

- [Reuse relationships](https://github.com/relsunkaev/effect-qb/blob/v0.30.0/docs/relations.md) in joins and filters and [check query plans](https://github.com/relsunkaev/effect-qb/blob/v0.30.0/docs/query-lint.md) with built-in or custom lint rules.
- [Stream typed rows into PostgreSQL](https://github.com/relsunkaev/effect-qb/blob/v0.30.0/docs/postgres-copy.md) with a driver that supports `COPY FROM STDIN`.
- [Check a database driver](https://github.com/relsunkaev/effect-qb/blob/v0.30.0/docs/driver-conformance.md) against a disposable database with `effect-qb/testing`.

## 0.29.1 - 2026-12-30

### PostgreSQL stream inserts

- `Pg.Bulk.insertStream` now rejects unknown columns at compile time, including optional keys and keys present on only one member of a row union. This works with direct calls, piped streams and exported writers.
- Keep the stream's inferred row type to catch typos. If an earlier annotation hides extra keys, runtime validation still rejects them. See [stream inserts](https://github.com/relsunkaev/effect-qb/blob/v0.29.1/docs/bulk-and-aggregates.md#stream-inserts).

`effect-db` now depends on `effect-qb` 0.29.1. The packed consumer tests cover the latest stable patch of Effect 4.0, 4.1 and 4.2.

## 0.29.0 - 2026-12-29

### PostgreSQL bulk writes

- Stream inserts with `Pg.Bulk.insertStream` or compose a sink with `Pg.Bulk.insertSink`. Choose one transaction per import or per batch. Concurrent producers can use the PostgreSQL executor on the same transaction.
- Insert or upsert arrays with a typed `returning` selection. Statements account for the bind parameters in updates and returned expressions as well as the input rows.
- Keep unique keys through table pipes and reject deferrable constraints and ambiguous composite targets for upserts.

### Aggregates and result types

- Filter, deduplicate and order aggregate inputs. PostgreSQL can collect arrays, JSON, objects and text, and compute continuous percentiles.
- Preserve stored JSON values, including large integers encoded as strings, and track nullable and missing fields through nested projections.
- Reduce repeated TypeScript inference in predicates and common table expressions.

See [bulk writes and aggregates](https://github.com/relsunkaev/effect-qb/blob/main/docs/bulk-and-aggregates.md) for a complete example. `effect-db` ships with the matching `effect-qb` dependency and CLI version.

## 0.28.1 - 2026-12-29

### PostgreSQL schema comparisons in `effect-db`

- A fresh push no longer reports drift when PostgreSQL adds an implicit text cast to a `varchar` argument such as `lower(label)`. If you use custom text function overloads, refresh your database snapshot so offline comparisons can distinguish them.
- Keep partial index predicates when pulling a schema. Pull and push now match renamed tables consistently. Pull a rename before changing the table structure to preserve its existing export.
- Preserve decimal scale and distinguish quoted column names from SQL keywords when comparing expressions.

### TypeScript inference in `effect-qb`

- Reduce compiler work for joined queries while preserving alias checks, grouping and nullability. The 24-query benchmark uses 15.2% fewer type instantiations than 0.28.0.
- Export tables with multiple options in a single `.pipe()` from composite TypeScript projects. Generated declarations retain their primary keys, generated columns and dialect restrictions.

## 0.28.0 - 2026-12-28

### Query composition and diagnostics

- Select fields with Effect’s `Struct` functions and use `Selection.optional` to distinguish a missing joined row from an object containing null values.
- Match normalized failures across PostgreSQL, MySQL and SQLite with `effect-qb/errors`. Opt into `Executor.withNormalizedTransaction` on each dialect to include transaction setup and cleanup.
- Inspect the encoded document and its limitations with `effect-qb/postgres/json-schema`. Use `deriveStrict` to require review when the generated constraint may differ from the decoder.

### Write safeguards and TypeScript

- When using `Executor.requireMutationFilter`, opt into an intentional full-table write with `Query.allowAllRows`. Each nested write needs its own approval.
- Catch invalid conditional write targets, nullable primary keys and unsupported PostgreSQL row locks earlier. Existing schemas with nullable primary keys must make those columns non-nullable.
- Re-export uncalled PostgreSQL, MySQL and SQLite helpers from composite TypeScript projects without leaking private package types into declaration files.
- Keep precise error types with smaller PostgreSQL and MySQL error catalogs.

### PostgreSQL migrations in `effect-db`

- Order changes around generated columns and flag changes to inputs that still have dependent columns.
- Preserve decimal scale in expressions and track dependencies on quoted enum types, including casts with a collation.

## 0.27.0 - 2026-12-28

### Query compilation and execution

- Compile a query once and bind named inputs with `Statement.make` and the dialect's `Compiler`.
- Inspect reads, writes, dependencies, SQL requirements and result columns. Check a target's known version and extensions with `effect-qb/inspection`.
- Inspect individual expressions with `Projection.describe`. Reuse projection codecs and derive a schema for decoded results with `Query.resultSchema`.
- Compose read-only and mutation policies, observation and tracing on executors. Render and binding failures now reach the Effect error channel.
- Preserve CTE scopes and parameter order, including nested writes, grouped expressions and expression-backed inserts. Build a recursive CTE with `Query.withRecursive(seed, name, step)`.
- Preserve stored JSON shapes in mutation results and use the column codec for window defaults.

### Compatibility

- Rendering and execution now reject unsupported SQL features, including those inside nested queries. Row locks carry the `locking` capability. Opaque SQL requires a permissive executor.
- Incomplete plans fail before driver execution. A database collation that returns a value outside the inferred literal type can cause a typed row decoding error.
- MySQL joined updates qualify their targets. Joined and multi-table writes reject single-table ordering and limits.
- Use `.columns` for derived fields whose names collide with source metadata. Set operands must project matching paths in the same order.
- Exported query plans and prepared statements support composite declaration emit. New packed checks cover strict optional properties, downstream imports and isolated CLI installation.

### PostgreSQL

- Define custom SQL types, scalar functions, aggregates and binary operators. Import trigram expressions from `effect-qb/postgres/trigram`.
- Declare domains, standalone sequences and typed views, including materialized views. Inspect dependency order, risks and available rollback SQL before applying changes.
- Plan validation for existing unvalidated constraints and track external extension dependencies.
- Save versioned catalogs, compare snapshots offline, check drift and verify migrations on a disposable database. Dry runs and checks leave the migration ledger untouched.

## 0.26.1 - 2026-12-11

### Packaging

- Composite projects can export inferred PostgreSQL tables with BIGINT, date, timestamp, and array columns, along with Effect functions that call `insertMany`. Their declarations reference public types from `effect-qb` and `effect-qb/postgres`.
- The packed-consumer test compiles the emitted declarations under pnpm's isolated linker and checks the column brands, nullability, and bulk-write error types.

## 0.26.0 - 2026-12-11

### Packaging

- All `effect-qb` entry points expose emitted declarations. Consumers can enable `exactOptionalPropertyTypes` and export inferred tables from composite projects that emit declarations.
- `effect-db` declares its PostgreSQL parser dependency so the CLI runs under pnpm's isolated dependency layout.

### Query inference

- Reduce the compiler work for `Query.from` and joins. Across the two optimizations, the 24-query benchmark went from 463,399 to 311,785 type instantiations. The README includes paired timings and reproduction instructions.
- Share dialect query types and builders, and generate MySQL error types from a compact catalog.

### Correctness

- Preserve both possible rows when a left join filters on a nullable column with `IS NULL`. The result type and decoder accept a matching row with a null value and an absent joined row.
- Validate bulk insert rows and value-source shapes, decode derived sources across rows, and render offset-only queries on MySQL and SQLite.
- Tighten database error guards and PostgreSQL migration handling for transaction boundaries, section markers, rollback locking, and numbered migration order.

## 0.25.0 - 2026-12-05

### Breaking Changes

- SQL predicate positions now require Boolean expressions with compatible query dependencies.
- Table checks must be row-local Boolean expressions. Check dialects constrain the table creation plan. With `noImplicitOverride`, table classes that define options use `static override`.
- Import JSON `merge` and `concat` from `Pg.Jsonb`, `Mysql.Json`, or `Sqlite.Json`. Their inputs and results follow the selected database's semantics.

### Features

- Add PostgreSQL JSON Schema predicates and column checks, including checks derived from the stored shape of Effect Schema codecs.
- Set PostgreSQL transaction isolation and retry on `SerializationFailureError`, including serialization conflicts raised during commit.
- Insert large PostgreSQL batches in one transaction with `insertMany`, which splits statements to stay within the bind parameter limit.
- Import versioned PostgreSQL SQL migrations for views, grants, policies, triggers, functions, and extensions.

### Fixes

- Preserve PostgreSQL JSON Schema checks in schema pull and migrations.
- Improve selector inference through table pipes and preserve decoded write types, JSON predicate metadata, and curried alias validation.
- Preserve grouped and window expression nullability and constrain raw SQLSTATE errors to the fields available before normalization.

### Compatibility

- Both packages now accept Effect `>=4.0.0 <5.0.0`. Packed consumers are checked on Effect 4.0.0, 4.1.5, and 4.2.0.

### Documentation

- Document typed concurrency errors and transaction retry boundaries for PostgreSQL, MySQL, and SQLite.

## 0.24.2 - 2026-11-03

### Fixes

- Preserve column types when two through nine table options share one `.pipe(...)` call.
- Retain row, update, and conflict-target metadata when context-bound option callbacks compose with ordinary transforms or standalone Effect `pipe`.
- Preserve CASE branch types, JSON expression metadata, and aggregate MATCH runtime metadata; accept schema tables in partial-index DDL.
- Restore effect-db temporary source discovery with Effect 4.0.3 and later 4.0.x releases by using Node Web Crypto for unique filenames.

### Compatibility

- Both packages now declare Effect `>=4.0.0 <4.1.0`. Effect 4.1 is not supported yet; effect-db also pins the matching Node platform shared package.

### Documentation and maintenance

- Add a runnable Node SQLite quick start and heading-based contents, with clearer setup and execution boundaries.
- Expand inline and composite table definitions, join-presence inference, grouped CTEs, cursor pagination, stored JSON updates, cardinality failures, and transaction rollback examples.
- Reorganize query and executor implementation owners, with regression coverage for clause ordering, correlated queries, stream cleanup, and SQLite fixture types.

### Known limitation

- Unannotated table-option selectors mixed with ordinary transforms can still lose contextual inference. The metadata fix covers explicitly context-bound callbacks; it does not repair every mixed-modifier shorthand.

## 0.24.1 - 2026-10-06

### Fixes

- fix(deps): allow compatible stable Effect 4 peers

### Docs

- docs: record human readability and flat-pipe conventions

### Tests

- test(pack): reject incompatible Effect consumer peers

### Chores

- chore(beads): record v0.24.0 publication and peer-range follow-up
- chore(beads): record peer compatibility verification

## 0.24.0 - 2026-10-05

### Breaking Changes

- build(deps)!: upgrade Effect family to stable 4.0.0

### Fixes

- fix(postgres): adapt native driver parameters and decoding
- fix(postgres): execute parsed migration statements in the existing transaction
- fix(sqlite): bind booleans as integers under the selected dialect

### Docs

- docs: document stable Effect and retain zero-major releases

### Tests

- test(schema): use native Effect arbitrary generation
- test(schema): verify derived codecs with TestSchema
- test(sqlite): verify packed consumers with native Node driver
- test(schema): benchmark opt-in JIT row decoding

### Build

- build(test): add native Node SQLite driver
- build(deps): add PostgreSQL parser for migration scripts

### Chores

- chore(beads): close v0.23.1 release

## 0.23.1 - 2026-09-09

### Fixes

- fix(sqlite): keep schema parser out of runtime bundles
- fix(build): preserve ESM modules for consumer tree shaking

### Tests

- test(bundle): verify runtime boundaries in packed consumers

### Build

- build: add esbuild for consumer bundle verification

### CI

- ci: add Node 26 verification and integration coverage

### Chores

- chore(beads): close v0.23.0 release
- chore(beads): record Node 26 and SQLite bundle verification
- chore(beads): close runtime bundle audit fixes
- chore(beads): track bundling patch release

## 0.23.0 - 2026-09-09

### Breaking Changes

- fix(executor)!: include row decode failures in read error types
- fix(json)!: use stored shapes for paths and mutations
- fix(coercion)!: enforce verified native cast and comparison rules
- fix(json)!: make native driver transport explicit

### Features

- feat(database): report foreign-key cycle witnesses in pull plans
- feat(executor): add safe diagnostics and opt-in schema inputs
- feat(json): compose reusable focuses with shape-changing replacements
- feat(numeric): add mysql and sqlite native division
- feat(numeric): add postgres native division

### Fixes

- fix(cli): restore optional flags and verify wizard safety
- fix(release): separate preparation from guarded publication
- fix(schema): distinguish omitted mutation keys from undefined
- fix(types): simplify datatype constraint for pipeable casts
- fix(test): isolate packed consumer installation from host state
- fix(json): preserve nullability through record key access
- fix(postgres): type json constructor parameters

### Refactors

- refactor(database): use Effect Graph for pull dependencies
- refactor(dialect): inherit equivalent standard rendering defaults
- refactor(datatypes): share witness construction without merging dialect policy
- refactor(renderer): share expression traversal and source naming
- refactor(renderer): share select assembly and JSON path grammar
- refactor(dsl): share literal and column construction
- refactor(numeric): share dialect binary expression assembly

### Docs

- docs(database): evaluate TypeScript 7 parser migration
- docs: record approved JSON and numeric contracts
- docs(cast): define native numeric precision semantics
- docs: add 0.23 migration guide

### Tests

- test(cli): typecheck scripted command coverage
- test(querybuilder): add schema-derived round-trip properties
- test(database): execute generated cyclic schema declarations
- test(cli): verify wizard dry-run selection
- test(schema): refresh generated README coverage after validation
- test(coercion): verify dialect cast and storage distinctions
- test(numeric): establish native division contract evidence
- test(renderer): capture cross-dialect expression SQL baselines
- test(cli): isolate Node command smoke test budgets

### Chores

- chore(beads): close v0.22.0 release
- chore(deps): update workspace dependencies
- chore(beads): track TypeScript 7 compatibility follow-up
- chore(deps): upgrade Effect packages to rc.112
- chore(beads): groom stale work and narrow remaining scope
- chore(beads): close release safety and start consumer verification
- chore(beads): reopen intermittent packed install investigation
- chore(beads): track merge and release verification

## 0.22.0 - 2026-07-30

### Breaking Changes

- refactor(querybuilder)!: tighten capability APIs
- refactor(querybuilder)!: move portable type witnesses to root
- refactor(querybuilder)!: enforce portable function boundaries

### Features

- feat(querybuilder): add typed composition and analytics
- feat(executor): add result contracts and query inspection
- feat(querybuilder): add dialect numeric functions

### Fixes

- fix(querybuilder): execute portable functions consistently

### Docs

- docs(querybuilder): document advanced composition and execution
- docs(querybuilder): clarify capability boundaries

### Tests

- test(querybuilder): cover advanced capabilities across dialects

### Chores

- chore(beads): close v0.21.0 release
- chore(beads): close querybuilder capability roadmap
- chore(beads): use HTTPS for Dolt sync
- chore(beads): record querybuilder API refinement
- chore(beads): track v0.22.0 release

## 0.21.0 - 2026-07-23

### Features

- feat(database): add level-aware CLI logging

### Fixes

- fix(database): run effectdb CLI on Node.js
- fix(database): generate valid extension-only pull sources
- fix(database): decode Postgres migration identifiers
- fix(database): report CLI failures on stderr
- fix(ci): preserve required check names

### Refactors

- refactor(database): route CLI output through Effect Terminal
- refactor(database): route I/O through Effect Platform services

### Docs

- docs(repo): prefer Effect Platform runtime services
- docs(database): explain portable runtime services
- docs(database): document CLI log levels

### Tests

- test(pack): verify effect-db runs without Bun
- test(database): exercise built CLI with Node
- test(database): cover injected platform services
- test(database): cover portable write services
- test(pack): exercise installed CLI against Postgres

### Build

- build(repo): add Node-native package verification

### CI

- ci: run Node integration across supported versions

### Chores

- chore(beads): close v0.20.0 release
- chore(beads): close Node CLI runtime fix
- chore(repo): document branch naming convention
- chore(repo): record esbuild runtime boundary
- chore(beads): close Node-native verification
- chore(beads): claim Effect Platform migration
- chore(beads): close Effect Platform migration
- chore(beads): claim CLI logging migration
- chore(beads): close CLI logging migration
- chore(beads): track Node release hardening

## 0.20.0 - 2026-07-13

### Breaking Changes

- feat(querybuilder)!: remove renderer make casing option
- feat(querybuilder)!: require callback table options
- feat(querybuilder)!: add path-aware JSON traversal
- feat(querybuilder)!: remove JSON asText aliases
- feat(querybuilder)!: consolidate cast surface
- feat(querybuilder)!: separate standard and dialect type helpers
- feat(querybuilder)!: remove executor withSavepoint helper

### Features

- feat: validate effect-db sql rows with SqlSchema
- feat: preserve schema issues in row decode errors
- feat(querybuilder): add table option namespaces
- feat(querybuilder): consolidate dialect helper exports
- feat(querybuilder): support row-local check callbacks
- feat(querybuilder): type-check conflict arbiters
- feat(querybuilder): enforce datatype matrix coverage

### Fixes

- fix: preserve json path schema transforms
- fix(database): emit package declarations
- fix(querybuilder): allow schema-backed jsonb scalar casts
- fix(querybuilder): render portable mysql datatypes as executable SQL
- fix(querybuilder): stabilize curried Cast.to inference; bump tsgo
- fix(database): canonicalize int and dec/decimal postgres type aliases
- fix(database): treat explicit noAction referential actions as the default
- fix(ci): publish npm packages with trusted authentication
- fix(release): consume unreleased changelog entries
- fix(release): classify beta GitHub releases
- fix(release): select stable changelog boundary

### Docs

- docs: cover opt-in Effect v4 schema codecs
- docs: record schema model migration decision
- docs: remove broken database beta guidance
- docs: update jsonb readme examples
- docs(readme): clarify type and json examples
- docs(readme): document json paths and cast type safety
- docs(readme): document conflict target type safety
- docs(readme): restructure code examples for clarity
- docs(readme): rewrite casting example, showcase more query features
- docs(readme): sharpen example salience
- docs(readme): show scoped executor transactions
- docs(readme): update beta install command

### Tests

- test: repair stale suite for effect 4.0.0-beta.92
- test(pack): use declared Effect peer version

### CI

- ci: add beta package deprecation path
- ci(release): publish querybuilder with bun

### Chores

- chore: migrate Effect dependency surface to v4 beta
- chore(release): prepare beta channel
- chore(release): v4.0.0-beta.66
- chore(beads): close readme check callback task
- chore(beads): record JSON type-safety epic
- chore: track @typescript/native-preview via the beta tag
- chore(beads): track effect v4 merge
- chore(beads): track v4 beta release
- chore(release): v4.0.0-beta.67
- chore(beads): record beta release publish blocker
- chore(effect): update beta dependencies to beta.92
- chore(beads): track beta.92 release
- chore(release): v4.0.0-beta.92
- chore(beads): record beta.92 publish blocker
- chore(beads): close beta.92 release
- chore(effect): update beta dependencies to beta.98
- chore(release): v4.0.0-beta.98
- chore(beads): close beta.98 release
- chore(beads): track v0.20.0 release

### Other

- bd init: initialize beads issue tracking
- Add datatype matrix coverage tests

## 4.0.0-beta.98 - 2026-07-13

### Fixes

- fix(database): canonicalize int and dec/decimal postgres type aliases
- fix(database): treat explicit noAction referential actions as the default
- fix(ci): publish npm packages with trusted authentication
- fix(release): consume unreleased changelog entries

### Tests

- test: repair stale suite for effect 4.0.0-beta.92
- test(pack): use declared Effect peer version

### Docs

- docs(readme): update beta install command

### Chores

- chore(beads): record beta.92 publish blocker
- chore(beads): close beta.92 release
- chore(effect): update beta dependencies to beta.98

## 4.0.0-beta.92 - 2026-06-30

### Chores

- chore(beads): record beta release publish blocker
- chore(effect): update beta dependencies to beta.92
- chore(beads): track beta.92 release

## 4.0.0-beta.67 - 2026-06-30

### Breaking Changes

- feat(querybuilder)!: remove renderer make casing option
- feat(querybuilder)!: require callback table options
- feat(querybuilder)!: add path-aware JSON traversal
- feat(querybuilder)!: remove JSON asText aliases
- feat(querybuilder)!: consolidate cast surface
- feat(querybuilder)!: separate standard and dialect type helpers
- feat(querybuilder)!: remove executor withSavepoint helper

### Features

- feat: validate effect-db sql rows with SqlSchema
- feat: preserve schema issues in row decode errors
- feat(querybuilder): add table option namespaces
- feat(querybuilder): consolidate dialect helper exports
- feat(querybuilder): support row-local check callbacks
- feat(querybuilder): type-check conflict arbiters
- feat(querybuilder): enforce datatype matrix coverage

### Fixes

- fix: preserve json path schema transforms
- fix(database): emit package declarations
- fix(querybuilder): allow schema-backed jsonb scalar casts
- fix(querybuilder): render portable mysql datatypes as executable SQL
- fix(querybuilder): stabilize curried Cast.to inference; bump tsgo

### Docs

- docs: cover opt-in Effect v4 schema codecs
- docs: record schema model migration decision
- docs: remove broken database beta guidance
- docs: update jsonb readme examples
- docs(readme): clarify type and json examples
- docs(readme): document json paths and cast type safety
- docs(readme): document conflict target type safety
- docs(readme): restructure code examples for clarity
- docs(readme): rewrite casting example, showcase more query features
- docs(readme): sharpen example salience
- docs(readme): show scoped executor transactions

### CI

- ci: add beta package deprecation path

### Chores

- chore: migrate Effect dependency surface to v4 beta
- chore(release): prepare beta channel
- chore(release): v4.0.0-beta.66
- chore(beads): close readme check callback task
- chore(beads): record JSON type-safety epic
- chore: track @typescript/native-preview via the beta tag
- chore(beads): track effect v4 merge
- chore(beads): track v4 beta release

### Other

- bd init: initialize beads issue tracking
- Add datatype matrix coverage tests

## 0.19.0 - 2026-05-27

### Breaking Changes

- feat(querybuilder)!: remove portable helpers from dialect namespaces

### Features

- feat(querybuilder): expose flat json helper modules
- feat(querybuilder): add casing shorthand and dialect query extensions

### Docs

- docs(readme): show json schema safety examples
- docs(readme): simplify type safety examples

### Tests

- test(dialects): cover standard helper import boundary

### CI

- ci(publish): publish querybuilder with npm
- ci(release): configure release git author

### Chores

- chore(beads): track npm publish blocker
- chore(beads): narrow npm publish blocker
- chore(release): allow workspace publish
- chore(beads): track dialect namespace cleanup
- chore(beads): close dialect namespace cleanup
- chore(beads): track v0.19.0 release

## 0.18.0 - 2026-05-26

### Breaking Changes

- feat(querybuilder)!: remove table schema factories

### Features

- feat: derive table schemas lazily
- feat(querybuilder): introduce standard dialect entrypoint
- feat(querybuilder): extract standard query DSL
- feat(querybuilder): add portable standard column types
- feat(querybuilder): expose standard dialect from package root
- feat(querybuilder): add composable identifier casing
- feat(querybuilder): add postgres schema composition
- feat(querybuilder): make dialect surfaces extension-only

### Fixes

- fix(querybuilder): reject mixed concrete standard plans
- fix(querybuilder): guard untyped mixed dialect plans
- fix(querybuilder): guard untyped mixed dialect executors
- fix(querybuilder): rename root standard namespace to sql
- fix(querybuilder): type renderer value mapping keys
- fix(querybuilder): remove root sql namespace
- fix(database): discover schema make factories
- fix(querybuilder): render cased foreign key targets
- fix(querybuilder): apply casing in mysql and sqlite renderers
- fix(querybuilder): apply casing in mysql and sqlite ddl
- fix(querybuilder): apply table casing to postgres ddl names
- fix(postgres): model cased schema identifiers
- fix(querybuilder): apply casing to mutation columns
- fix(querybuilder): apply casing to generated ddl expressions
- fix(mysql): apply casing to delete target lists
- fix(querybuilder): apply casing to update assignments
- fix(querybuilder): preserve query-local source casing
- fix(querybuilder): preserve casing in nested renderers
- fix(querybuilder): reject malformed between predicates
- fix(querybuilder): reject malformed coalesce expressions
- fix(querybuilder): reject malformed concat expressions
- fix(querybuilder): reject malformed boolean combinators
- fix(querybuilder): reject malformed membership predicates
- fix(querybuilder): reject malformed case expressions
- fix(querybuilder): reject case expressions without fallback
- fix(querybuilder): reject incomplete case branches
- fix(querybuilder): reject window over without aggregate
- fix(querybuilder): reject invalid window order directions
- fix(querybuilder): reject window order terms without values
- fix(querybuilder): reject window partition terms without values
- fix(querybuilder): reject invalid quantified operators
- fix(querybuilder): reject malformed collations
- fix(querybuilder): reject current date arguments
- fix(querybuilder): reject malformed extract calls
- fix(querybuilder): reject empty function names
- fix(querybuilder): reject malformed function arguments
- fix(querybuilder): reject malformed case branches
- fix(querybuilder): reject malformed window clauses
- fix(querybuilder): reject malformed cast targets
- fix(querybuilder): reject malformed variadic values
- fix(querybuilder): reject malformed json builders
- fix(querybuilder): reject malformed json builder entries
- fix(querybuilder): reject malformed json key predicates
- fix(querybuilder): reject empty sql json paths
- fix(querybuilder): reject mysql json wildcard mutations
- fix(mysql): use standard tables in integration coverage
- fix(integration): use standard tables in dialect suites
- fix(querybuilder): reject malformed unary expressions
- fix(querybuilder): reject malformed binary expressions
- fix(querybuilder): reject malformed grouped casts
- fix(querybuilder): reject malformed cast operands
- fix(querybuilder): reject malformed collate operands
- fix(querybuilder): reject malformed function arguments
- fix(querybuilder): reject malformed function names
- fix(querybuilder): reject malformed grouped variadics
- fix(querybuilder): reject malformed grouped case expressions
- fix(querybuilder): reject malformed subquery operands
- fix(querybuilder): reject malformed grouped json expressions
- fix(querybuilder): reject malformed json path segments
- fix(querybuilder): reject grouped invalid date literals
- fix(querybuilder): reject invalid date predicates
- fix(querybuilder): reject invalid date normalization
- fix(querybuilder): reject invalid date ddl defaults
- fix(querybuilder): reject malformed plan clauses
- fix(querybuilder): reject malformed optional plan arrays
- fix(querybuilder): reject malformed mutation column arrays
- fix(querybuilder): reject malformed unnest insert metadata
- fix(querybuilder): reject malformed insert target metadata
- fix(querybuilder): reject malformed ddl table options
- fix(querybuilder): reject malformed ddl option entries
- fix(querybuilder): reject malformed ddl check constraints
- fix(querybuilder): validate schema model table options
- fix(querybuilder): reject unknown schema table options
- fix(querybuilder): validate schema index key metadata
- fix(querybuilder): reject non-array table options
- fix(querybuilder): validate foreign key reference identifiers
- fix(querybuilder): validate table option names
- fix(querybuilder): validate index support identifiers
- fix(querybuilder): validate table option boolean flags
- fix(querybuilder): validate row lock flags
- fix(querybuilder): validate statement option flags
- fix(querybuilder): validate statement identifiers
- fix(querybuilder): validate conflict constraint names
- fix(querybuilder): validate conflict target columns
- fix(postgres): apply schema casing to enum and sequence namespaces
- fix(ddl): reject postgres-only check options outside postgres
- fix(ddl): reject unsupported deferrable constraints
- fix(standard): reject non-portable constraint options
- fix(ddl): reject unsupported identity columns
- fix(standard): reject identity column metadata
- fix(ddl): reject unsupported array columns
- fix(mutation): reject invalid conflict predicates
- fix(mutation): reject unsupported conflict targets
- fix(query): reject conflicting lock wait modes
- fix(query): reject ungrouped having predicates
- fix(query): reject ungrouped order terms
- fix(postgres): reject invalid distinct on ordering
- fix(standard): reject unsupported index existence modifiers
- fix(standard): reject unsupported table existence modifiers
- fix(standard): reject regex predicates
- fix(standard): reject mutation returning
- fix(standard): reject insert conflict clauses
- fix(renderer): reject excluded outside conflicts
- fix(standard): reject joined mutations
- fix(standard): reject row locking
- fix(standard): reject truncate statements
- fix(standard): reject full joins
- fix(standard): reject lateral sources
- fix(standard): reject quantified comparisons
- fix(standard): reject non-union set all variants
- fix(querybuilder): validate rendered function identifiers
- fix(querybuilder): validate table function identifiers
- fix(querybuilder): reject empty SQL identifiers
- fix(querybuilder): reject empty db type names
- fix(querybuilder): validate DDL type overrides
- fix(querybuilder): reject empty table names in types
- fix(querybuilder): reject empty identifier factories in types
- fix(querybuilder): reject empty table field names in types
- fix(querybuilder): type casing pipe targets
- fix(querybuilder): reject empty class table names in types
- fix(querybuilder): reject empty direct table schema names in types
- fix(querybuilder): reject empty table option names in types
- fix(querybuilder): reject empty postgres index metadata in types
- fix(querybuilder): reject empty inline column metadata in types
- fix(querybuilder): require literal aliases in types
- fix(querybuilder): trust typed projections in built-in renderers
- fix(querybuilder): reject empty json path strings in types
- fix(querybuilder): reject empty db type names in types
- fix(querybuilder): reject empty conflict constraint names in types
- fix(querybuilder): reject unsafe function identifiers in types
- fix(querybuilder): reject malformed function calls in types
- fix(querybuilder): reject empty statement and index names in types
- fix(querybuilder): support direct foreign-key reference payloads in renderers
- fix(querybuilder): support direct foreign-key reference payloads in schema models
- fix(querybuilder): handle empty index key arrays in schema mapping
- fix(querybuilder): handle empty option columns under casing in schema mapping
- fix(querybuilder): tolerate non-string option names under casing
- fix(querybuilder): tolerate non-string foreign-key identifiers under casing
- fix(querybuilder): allow non-object foreign-key reference targets
- fix(querybuilder): tolerate malformed index predicates in schema mapping
- fix(querybuilder): preserve malformed foreign-key reference columns
- fix(querybuilder): trust foreign-key local column metadata
- fix(querybuilder): trust malformed non-index option columns
- fix(querybuilder): trust malformed index option columns
- fix(querybuilder): preserve unknown table option kinds
- fix(querybuilder): trust malformed table option entries
- fix(querybuilder): normalize non-array table option metadata
- fix(querybuilder): avoid malformed primary key option crashes
- fix(querybuilder): trust conflicting primary key metadata
- fix(querybuilder): handle malformed index key metadata
- fix(querybuilder): ignore malformed option entries during ddl rendering
- fix(querybuilder): normalize non-array table options in ddl renderers
- fix(database): ignore malformed table options in postgres schema diff
- fix(database): ignore malformed options in postgres create-table sql
- fix(querybuilder): preserve malformed index keys in source table models
- fix(database): skip malformed index keys in postgres schema planning
- fix(database): normalize malformed index keys in postgres pull planning
- fix(database): harden postgres pull option traversal
- fix(database): guard malformed constraint columns in postgres pull
- fix(database): validate constraint shapes in postgres schema planning
- fix(database): tolerate malformed index include metadata
- fix(database): normalize index include metadata in postgres pull
- fix(database): ignore malformed index predicates in schema planning
- fix(database): skip malformed check predicates in schema planning
- fix(database): validate check predicates in postgres pull planning
- fix(database): tolerate malformed index predicates in postgres pull planning
- fix(database): tolerate malformed postgres index expression metadata
- fix(postgres): type cased schema metadata mappings

### Refactors

- refactor(querybuilder): delegate rendering through sql dialect
- refactor(querybuilder): use postgres schema namespace consistently
- refactor(querybuilder): tighten unnecessary unknown annotations
- refactor(querybuilder): remove unnecessary unknown bridges

### Docs

- docs(readme): document sqlite and jsonb narrowing
- docs(querybuilder): specify standard dialect end state
- docs(readme): add chapter planning notes
- docs(readme): rewrite guide from chapter notes
- docs(readme): organize guide hierarchy
- docs(readme): expand type safety guide
- docs(readme): promote type safety guide
- docs(readme): remove chapter planning notes

### Tests

- test: cover table schema helper surface
- test(querybuilder): cover standard concrete narrowing
- test(querybuilder): cover standard portable query rendering
- test(querybuilder): cover standard mutation rendering
- test(querybuilder): cover postgres schema namespace surface
- test(querybuilder): cover value mapping key surfaces
- test(pack): smoke root table and column imports

### Chores

- chore(repo): map stale release bot identity
- chore(repo): map bare release email
- chore(deps): make effect packages peer dependencies
- chore(beads): record standard dialect follow-up status
- chore(beads): close standard api cleanup task
- chore(beads): record querybuilder audit progress
- chore(beads): record continued querybuilder audit
- chore(beads): record update assignment audit
- chore(beads): record source casing audit
- chore(beads): record nested renderer audit
- chore(beads): close runtime validation issue
- chore(beads): record having audit slice
- chore(beads): record grouped order audit slice
- chore(beads): record distinct on audit slice
- chore(beads): record standard index audit slice
- chore(beads): record standard table audit slice
- chore(beads): record standard regex audit slice
- chore(beads): record standard returning audit slice
- chore(beads): record standard conflict audit slice
- chore(beads): record excluded scope audit slice
- chore(beads): record joined mutation audit slice
- chore(beads): record row locking audit slice
- chore(beads): record truncate audit slice
- chore(beads): record full join audit slice
- chore(beads): record lateral audit slice
- chore(beads): record quantified comparison audit slice
- chore(beads): record set all audit slice
- chore(beads): preserve audit notes

### Performance

- perf(querybuilder): remove type-covered runtime validation
- perf(runtime): remove redundant conflict and lock guards
- perf(runtime): remove redundant ddl target guards
- perf(runtime): remove redundant conflict column checks
- perf(runtime): remove redundant query shape guards
- perf(runtime): remove redundant plan composition guards
- perf(runtime): remove redundant mutation guards
- perf(runtime): remove redundant generated dsl checks
- perf(runtime): remove redundant distinctOn arity guard
- perf(querybuilder): remove type-covered runtime validation
- perf(querybuilder): remove type-covered renderer validation
- perf(querybuilder): remove type-covered alias validation
- perf(querybuilder): remove type-covered casing validation
- perf(querybuilder): defer statement identifier validation to renderer
- perf(querybuilder): remove type-covered conflict constraint guard
- perf(querybuilder): remove type-covered statement identifier guard
- perf(querybuilder): trust typed db type names in renderers
- perf(querybuilder): remove type-covered cast target validation
- perf(querybuilder): remove type-covered from statement guard
- perf(querybuilder): remove type-covered ddl clause guards
- perf(querybuilder): remove type-covered transaction kind guard
- perf(querybuilder): remove type-covered query statement guard
- perf(querybuilder): remove type-covered merge action guards
- perf(querybuilder): remove mixed variadic pipe runtime guard
- perf(querybuilder): remove cast grouping-key runtime guard
- perf(querybuilder): remove aliased table option runtime guard
- perf(querybuilder): remove class option primary-key runtime guard
- perf(querybuilder): remove json key grouping runtime guard
- perf(querybuilder): remove json path grouping runtime guards
- perf(querybuilder): remove grouping fallback runtime guard
- perf(querybuilder): defer grouped invalid-date validation to render boundaries
- perf(querybuilder): normalize grouping collation keys
- perf(querybuilder): remove foreign-key reference-column runtime guard
- perf(querybuilder): remove foreign-key local-column runtime guard
- perf(querybuilder): remove empty index option runtime guard
- perf(querybuilder): remove foreign-key known-columns runtime guard
- perf(querybuilder): remove foreign-key arity runtime guard
- perf(querybuilder): remove foreign-key resolver runtime guard
- perf(querybuilder): defer foreign-key action validation to renderers
- perf(querybuilder): remove index key-array runtime guard
- perf(querybuilder): skip malformed index key metadata entries
- perf(querybuilder): remove table option-name runtime guard
- perf(querybuilder): remove table option boolean-flag guards
- perf(querybuilder): remove index identifier runtime guards
- perf(querybuilder): remove foreign-key identifier runtime guards
- perf(querybuilder): remove nullable-primary-key runtime guard
- perf(querybuilder): remove non-index column-count runtime guard
- perf(querybuilder): remove unknown-column runtime guards
- perf(querybuilder): remove index key runtime validation guards
- perf(querybuilder): remove check option runtime validation guards
- perf(querybuilder): remove index include runtime array guard

### Other

- bd init: initialize beads issue tracking

## 0.17.0 - 2026-05-12

### Features

- feat(querybuilder): add sqlite dialect

### Fixes

- fix(querybuilder): enforce render and decode completeness
- fix(querybuilder): reject unsupported mysql sql
- fix(querybuilder): render ddl identifiers safely
- fix(querybuilder): validate nested query rendering
- fix(querybuilder): reject unsupported postgres modifiers
- fix(querybuilder): reject unsupported runtime clauses
- fix(querybuilder): preserve renderer row types
- fix(querybuilder): reject missing nested aliases
- fix(postgres): quote schema enum column types
- fix(database): preserve quoted ddl enum filters
- fix(database): canonicalize quoted qualified types
- fix(postgres): align enum type name literals
- fix(postgres): quote sequence nextval names
- fix(database): parse quoted sequence defaults
- fix(database): infer quoted qualified type kinds
- fix(database): pull quoted enum arrays
- fix(database): preserve dotted sequence pull keys
- fix(database): preserve dotted discovered identities
- fix(database): parse quoted index support identifiers
- fix(database): parse quoted migration table names
- fix(database): preserve dotted introspected table keys
- fix(querybuilder): escape json predicate path keys
- fix(querybuilder): compare set projection paths structurally
- fix(querybuilder): preserve dotted predicate source names
- fix(querybuilder): escape predicate keys in type facts
- fix(database): reject malformed migration table identifiers
- fix(querybuilder): escape dotted grouping keys
- fix(querybuilder): support json expression grouping keys
- fix(querybuilder): escape json grouping identity segments
- fix(querybuilder): support binary predicate grouping keys
- fix(querybuilder): support collate grouping identity
- fix(querybuilder): support function grouping keys
- fix(querybuilder): support subquery grouping keys
- fix(querybuilder): validate derived projection aliases
- fix(querybuilder): reject invalid derived aliases in types
- fix(querybuilder): validate cte lateral aliases in types
- fix(querybuilder): restrict excluded to columns
- fix(querybuilder): infer values rows across tuple
- fix(querybuilder): type-check unnest column lengths
- fix(querybuilder): type-reject mysql merge
- fix(querybuilder): reject empty table option columns
- fix(querybuilder): type-check foreign key arity
- fix(querybuilder): require rich index target
- fix(querybuilder): validate rich index columns in types
- fix(querybuilder): preserve rich constraint columns in types
- fix(querybuilder): type-check foreign key columns
- fix(querybuilder): type-check schema table options
- fix(querybuilder): specialize postgres schema tables
- fix(querybuilder): type-check class option columns
- fix(querybuilder): reject cross-dialect from sources
- fix(querybuilder): reject cross-dialect join sources
- fix(querybuilder): reject cross-dialect structured source expressions
- fix(querybuilder): reject cross-dialect table function expressions
- fix(querybuilder): track distinct on expression sources
- fix(querybuilder): reject mixed dialect plans
- fix(querybuilder): track conflict target predicates
- fix(querybuilder): require merge action clauses
- fix(querybuilder): reject mixed mutation tuple targets
- fix(querybuilder): specialize public mutation input dialects
- fix(querybuilder): reject tuple update value dialects
- fix(querybuilder): reject upsert value dialects
- fix(querybuilder): reject mutation value dialects
- fix(querybuilder): track insert source dialects
- fix(executor): decode custom projection aliases by path
- fix(renderer): validate custom projection paths
- fix(querybuilder): allow reordered values row keys
- fix(querybuilder): reject empty values rows
- fix(querybuilder): validate unnest column arrays
- fix(querybuilder): reject incomplete derived sources
- fix(querybuilder): enforce lateral source requirements
- fix(querybuilder): reject incomplete set operands
- fix(querybuilder): keep insert select source requirements
- fix(querybuilder): reject mutation subquery expressions
- fix(querybuilder): avoid duplicate nested ctes
- fix(mysql): reject data modifying ctes
- fix(querybuilder): reject mutation inline sources
- fix(querybuilder): preserve cross join facts
- fix(querybuilder): preserve structured from facts
- fix(querybuilder): preserve set result facts
- fix(querybuilder): preserve only common set facts
- fix(json): respect createMissing false types
- fix(mysql): honor json set createMissing false
- fix(mysql): render json array inserts correctly
- fix(mysql): render negative json indexes
- fix(mysql): render negative json slices
- fix(mysql): render recursive json descent
- fix(json): reject non-exact mutation paths
- fix(mysql): type scalar json length
- fix(json): type array keys as null
- fix(mysql): type json type names
- fix(mysql): reject unsupported json helpers
- fix(postgres): render json keys as json
- fix(postgres): type json scalar text
- fix(postgres): preserve curried json helper types
- fix(json): type negative tuple indexes
- fix(json): preserve mutation value literals
- fix(executor): decode json string scalars
- fix(executor): preserve schema-valid json strings
- fix(json): distribute nullable helper result types
- fix(executor): allow schema-valid json nulls
- fix(executor): reject non-finite json numbers
- fix(executor): validate normalized json values
- fix(postgres): preserve json string mutation values
- fix(executor): reject normalized non-finite numbers
- fix(executor): validate derived finite numbers
- fix(executor): canonicalize decimal negative zero
- fix(executor): reject impossible local dates
- fix(executor): validate normalized local dates
- fix(executor): validate temporal runtime strings
- fix(executor): validate canonical numeric strings
- fix(executor): pad early Date years
- fix(mutation): normalize raw column values
- fix(mutation): normalize unnest array values
- fix(mutation): normalize literal expression values
- fix(mutation): validate normalized column values
- fix(mysql): prioritize returning cte errors
- fix(executor): reject loose local date strings
- fix(executor): reject non-decimal numeric strings
- fix(json): escape control characters in path keys
- fix(mysql): tighten error catalog type guards
- fix(errors): parse numeric fields as decimal strings
- fix(executor): reject non-plain json objects
- fix(rendering): reject invalid date literal params
- fix(runtime): reject non-finite json primitives
- fix(sqlite): store json strings as json text
- fix(querybuilder): harden statement edge cases
- fix(querybuilder): reject invalid statement edge cases
- fix(querybuilder): reject unsupported unique ddl options
- fix(sqlite): preserve nested json values
- fix(mysql): preserve nested json values
- fix(sqlite): preserve json merge literals
- fix(mysql): render json path exists segments
- fix(sqlite): render json path exists segments
- fix(mysql): encode structured json inserts
- fix(querybuilder): validate unnest insert values
- fix(querybuilder): reject unknown conflict targets
- fix(mysql): reject scoped conflict targets
- fix(sqlite): type scoped conflict predicates
- fix(mysql): reject object conflict targets
- fix(sqlite): reject ignored mutation modifiers
- fix(postgres): reject delete lock modifiers
- fix(sqlite): avoid invalid rendered sql
- fix(sqlite): render derived value sources without column aliases
- fix(querybuilder): inline ddl expression literals
- fix(sqlite): render set operations as compound selects
- fix(sqlite): reject unsupported set all variants
- fix(sqlite): reject unsupported json wildcard paths
- fix(sqlite): render temporal helpers with sqlite functions
- fix(sqlite): reject unsupported json array inserts
- fix(postgres): bind json array indexes as numbers
- fix(sqlite): reject empty update assignments
- fix(querybuilder): reject unsupported dialect syntax
- fix(querybuilder): accept single ddl index columns
- fix(sqlite): reject all transaction options
- fix(querybuilder): narrow unique options by dialect
- fix(sqlite): type-reject lateral sources
- fix(sqlite): type-reject truncate statements
- fix(sqlite): type-reject row locks
- fix(sqlite): type-reject unsupported set all operators
- fix(sqlite): type-reject unsupported read predicates
- fix(sqlite): type-reject container operators
- fix(querybuilder): type-reject conflicting lock options
- fix(sqlite): type-reject unsupported json path segments
- fix(sqlite): type-reject json array inserts
- fix(querybuilder): require conflict updates for action predicates
- fix(querybuilder): type-reject empty update assignments
- fix(postgres): type-reject empty merge actions
- fix(sqlite): type-reject joined deletes
- fix(mysql): type-reject empty selections
- fix(sqlite): reject empty selections
- fix(querybuilder): reject empty conflict updates
- fix(querybuilder): reject empty upsert updates
- fix(querybuilder): validate upsert conflict columns
- fix(querybuilder): accept string conflict columns
- fix(querybuilder): reject empty returning selections
- fix(querybuilder): reject scalar selections
- fix(querybuilder): validate selection leaves
- fix(postgres): reject empty distinct on
- fix(querybuilder): reject empty group by
- fix(querybuilder): reject invalid order directions
- fix(querybuilder): reject invalid lock modes
- fix(querybuilder): reject invalid window order directions
- fix(postgres): normalize rich index columns
- fix(database): reject invalid index key modifiers
- fix(database): validate index methods
- fix(querybuilder): reject invalid foreign key actions
- fix(querybuilder): validate rendered isolation levels
- fix(querybuilder): validate rendered lock modes
- fix(querybuilder): reject invalid transaction kinds
- fix(querybuilder): reject invalid statement kinds
- fix(querybuilder): reject unknown table options
- fix(querybuilder): reject mismatched ddl payloads
- fix(querybuilder): reject mismatched truncate payloads
- fix(postgres): reject invalid merge discriminants
- fix(querybuilder): reject invalid insert sources
- fix(querybuilder): reject invalid conflict discriminants
- fix(querybuilder): harden query and mutation runtime guards
- fix(querybuilder): validate ddl table targets
- fix(querybuilder): type dialect driver factories

### Tests

- test(querybuilder): cover postgres cte scoping
- test(database): cover postgres schema diff edge cases
- test(querybuilder): cover missing projection decode
- test(querybuilder): reproduce mysql legality type gaps
- test(querybuilder): reproduce renderer row type gap
- test(querybuilder): reproduce mysql runtime legality gaps
- test(querybuilder): reproduce mysql nested json delete path bug
- test(querybuilder): reproduce mysql json path parameter order bug
- test(querybuilder): reproduce ddl check qualification bug
- test(querybuilder): reproduce postgres drop index schema bug
- test(querybuilder): reproduce incomplete plan render bug
- test(querybuilder): reproduce set operand runtime validation bug
- test(querybuilder): reproduce ignored statement filter bug
- test(querybuilder): reproduce ignored merge returning bug
- test(querybuilder): reproduce ignored distinct modifier bug
- test(querybuilder): reproduce ignored offset modifier bug
- test(querybuilder): reproduce ignored limit modifier bug
- test(querybuilder): reproduce ignored order modifier bug
- test(querybuilder): reproduce ignored lock modifier bug
- test(querybuilder): reproduce ignored ddl returning bug
- test(querybuilder): cover transaction source rejection
- test(querybuilder): reproduce ignored having predicate bug
- test(querybuilder): reproduce ignored group modifier bug
- test(querybuilder): reproduce ignored join modifier bug
- test(querybuilder): reproduce ignored transaction filter bug
- test(querybuilder): reproduce ignored ddl index returning bug
- test(querybuilder): reproduce ignored ddl drop filter bug
- test(querybuilder): reproduce ignored ddl index filter bug
- test(querybuilder): reproduce nested projection decode gap
- test(querybuilder): reproduce streamed nested decode gap
- test(querybuilder): cover byte and array decoding
- test(querybuilder): align implication row fixtures
- test(querybuilder): cover executor value mapping params
- test(database): cover migration file parsing
- test(database): reproduce quoted enum column ddl
- test(database): typecheck migration parser coverage
- test(database): reproduce quoted enum filter gap
- test(database): reproduce quoted qualified type canonicalization
- test(postgres): reproduce quoted enum type name types
- test(postgres): reproduce quoted sequence nextval
- test(database): reproduce quoted sequence pull gap
- test(database): reproduce quoted type kind inference
- test(database): reproduce quoted enum array pull gap
- test(database): reproduce dotted sequence pull gap
- test(database): reproduce discovered dotted enum identity collapse
- test(database): reproduce quoted index support identifier rendering
- test(database): reproduce quoted migration table parsing
- test(database): reproduce introspected dotted table identity collapse
- test(querybuilder): reproduce dotted json path predicate key collapse
- test(querybuilder): cover dotted predicate column keys
- test(querybuilder): reproduce set projection dotted path collision
- test(querybuilder): cover dotted set operand type shape
- test(querybuilder): reproduce dotted source dependency collision
- test(querybuilder): cover dotted source dependencies
- test(querybuilder): reproduce dotted table source promotion
- test(querybuilder): reproduce dotted source promotion types
- test(database): reproduce malformed migration table config
- test(package): cover dotted source types in pack smoke
- test(querybuilder): reproduce dotted grouping key collision
- test(querybuilder): reproduce json grouping key support
- test(querybuilder): reproduce json grouping path collisions
- test(querybuilder): reproduce regex grouping key support
- test(querybuilder): reproduce collate grouping key support
- test(querybuilder): reproduce collate grouping type identity
- test(querybuilder): reproduce function grouping key support
- test(querybuilder): reproduce exists grouping key support
- test(querybuilder): cover quantified subquery grouping
- test(querybuilder): reproduce derived alias collision
- test(querybuilder): reproduce derived alias type gaps
- test(querybuilder): cover curried derived alias types
- test(querybuilder): reproduce cte lateral alias type gaps
- test(querybuilder): reproduce excluded expression type gap
- test(querybuilder): reproduce values row type gaps
- test(querybuilder): reproduce unnest length type gap
- test(querybuilder): reproduce mysql merge type gap
- test(querybuilder): reproduce empty table option type gaps
- test(querybuilder): reproduce foreign key arity type gap
- test(querybuilder): reproduce rich index shape gap
- test(querybuilder): reproduce rich index column type gaps
- test(querybuilder): reproduce rich constraint column type gaps
- test(querybuilder): reproduce foreign key column type gaps
- test(querybuilder): cover mysql foreign key column types
- test(querybuilder): reproduce schema table option type gaps
- test(querybuilder): reproduce postgres schema dialect leak
- test(querybuilder): reproduce class option column type gaps
- test(querybuilder): reproduce cross-dialect source type gaps
- test(querybuilder): reproduce cross-dialect join type gaps
- test(querybuilder): cover cross-dialect mutation targets
- test(querybuilder): cover cross-dialect ddl targets
- test(querybuilder): cover cross-dialect expressions
- test(querybuilder): cover cross-dialect merge inputs
- test(querybuilder): reproduce cross-dialect structured source expressions
- test(querybuilder): reproduce cross-dialect table function expressions
- test(querybuilder): reproduce distinct on source gap
- test(querybuilder): reproduce mixed dialect render gap
- test(querybuilder): reproduce conflict target predicate source gap
- test(querybuilder): cover cross-dialect merge predicates
- test(querybuilder): cover complete merge plans
- test(querybuilder): reproduce empty merge action gap
- test(querybuilder): cover cross-dialect merge clauses
- test(querybuilder): reproduce mixed mutation tuple targets
- test(querybuilder): reproduce widened mutation value dialect gap
- test(querybuilder): cover widened predicate dialects
- test(querybuilder): reproduce tuple update value dialect gap
- test(querybuilder): reproduce upsert value dialect gaps
- test(querybuilder): reproduce mutation value dialect gaps
- test(querybuilder): reproduce insert source dialect gap
- test(querybuilder): cover invalid returning selections
- test(querybuilder): cover mutation clause dialects
- test(querybuilder): cover cross-dialect set operands
- test(querybuilder): cover wrapped source dialects
- test(querybuilder): cover lateral source dialects
- test(executor): reproduce custom projection alias decode
- test(renderer): reproduce invalid custom projection path
- test(querybuilder): reproduce values row order mismatch
- test(querybuilder): reproduce empty values rows
- test(querybuilder): reproduce invalid unnest values
- test(mysql): cover unsupported generateSeries rendering
- test(querybuilder): cover numeric clause dialects
- test(querybuilder): reproduce incomplete derived sources
- test(querybuilder): reproduce premature lateral joins
- test(querybuilder): reproduce incomplete set operands
- test(querybuilder): reproduce incomplete insert select source
- test(querybuilder): reproduce mutation subquery expression
- test(querybuilder): cover cte source rendering
- test(querybuilder): reproduce duplicate nested ctes
- test(mysql): reproduce data modifying cte
- test(querybuilder): reproduce mutation inline sources
- test(querybuilder): cover curried mutation derived source
- test(querybuilder): reproduce cross join lost facts
- test(querybuilder): reproduce structured from lost facts
- test(querybuilder): reproduce set result lost facts
- test(querybuilder): reproduce unsound set narrowing
- test(package): cover packed query type facts
- test(json): reproduce createMissing false set type
- test(mysql): reproduce json set createMissing false
- test(mysql): reproduce json array insert rendering
- test(mysql): reproduce negative json index rendering
- test(mysql): reproduce negative json slice rendering
- test(mysql): reproduce recursive json path rendering
- test(json): reproduce wildcard mutation path types
- test(mysql): reproduce scalar json length type
- test(json): reproduce array json keys type
- test(mysql): reproduce json type name casing
- test(mysql): reproduce unsupported json helper types
- test(postgres): reproduce json keys array rendering
- test(postgres): reproduce json scalar text types
- test(postgres): reproduce curried json helper types
- test(json): reproduce negative tuple index type
- test(json): reproduce mutation value widening
- test(pack): cover exported json path types
- test(types): cover null-leading coalesce strings
- test(executor): cover record cast decoding
- test(executor): reproduce json string scalar decode
- test(executor): reproduce numeric-looking json string decode
- test(json): reproduce nullable helper union types
- test(executor): cover instant normalization
- test(executor): reproduce json null schema decode
- test(executor): reproduce non-finite json numbers
- test(executor): reproduce normalized json number validation
- test(postgres): reproduce json string mutation encoding
- test(mysql): cover json string insert encoding
- test(postgres): cover json helper string encoding
- test(mysql): cover json helper string encoding
- test(executor): reproduce normalized non-finite numbers
- test(executor): reproduce normalized aggregate infinity
- test(executor): cover normalized window finite numbers
- test(executor): reproduce decimal negative zero
- test(executor): reproduce impossible local date
- test(executor): reproduce normalized impossible local date
- test(executor): reproduce impossible temporal values
- test(executor): reproduce noncanonical normalized numeric strings
- test(executor): reproduce noncanonical normalized bigint strings
- test(executor): reproduce unpadded early Date years
- test(postgres): reproduce unvalidated insert params
- test(postgres): reproduce unvalidated unnest insert params
- test(postgres): reproduce unvalidated literal insert params
- test(postgres): reproduce unvalidated normalized insert values
- test(postgres): cover mutation value canonicalization
- test(json): use valid mutation UUID fixtures
- test(executor): reproduce prefixed local date coercion
- test(executor): reproduce hex numeric string coercion
- test(json): reproduce control character path escaping
- test(mysql): reproduce loose error catalog guards
- test(errors): reproduce loose numeric field parsing
- test(executor): reproduce non-plain json object acceptance
- test(executor): cover normalized json object domain
- test(postgres): cover invalid date insert objects
- test(rendering): reproduce invalid date literal params
- test(sqlite): cover json merge structured operands
- test(sqlite): cover partial conflict target execution
- test(sqlite): cover returning mutations
- test(sqlite): cover right and full joins
- test(sqlite): cover composed executor workflows

### CI

- ci: fix package manager setup caches

## 0.16.0 - 2026-05-12

### Features

- feat(querybuilder): narrow jsonb unions from discriminator predicates
- feat(querybuilder): carry predicate facts through query plans
- feat(querybuilder): expand predicate fact output narrowing
- feat(querybuilder): add driver value mappings

### Docs

- docs: document stream execution in readme

### Tests

- test(querybuilder): cover driver value mapping types

### Chores

- chore: use tsgo beta channel

## 0.15.0 - 2026-04-14

### Features

- feat(querybuilder): add stream execution APIs

### Fixes

- fix(column): preserve bound-column brands in result rows
- fix(query): allow any comparisons and drop unsafeAny in tests
- fix: align typecheck docs and tests with tsgo
- fix(querybuilder): enforce string length limits in schemas
- fix(database): stabilize postgres pull and migrations

### Refactors

- refactor(query): reduce type instantiation depth
- refactor: rename Expression and Plan to Scalar and RowSet
- refactor(postgres): move private implementation under postgres/internal
- refactor(mysql): move private implementation under mysql/internal
- refactor(querybuilder): split dialect internals and simplify typing
- refactor: overhaul query builder internals

### Docs

- docs(readme): refresh query examples
- docs(readme): refocus error handling examples
- docs(readme): use a real read-plan error example

### Tests

- test(readme): typecheck documented examples
- test(errors): cover tagged postgres executor handlers
- test: isolate bun coverage config for scripted runs

### Build

- build(packages): declare node 22 support
- build(packages): point declaration facades at js outputs

### CI

- ci(workflows): dispatch publish from release
- ci(publish): set npm token env for bun publish
- ci: add node 22 smoke lane

### Chores

- chore(scripts): remove mysql error catalog generator
- chore(gitignore): ignore ts trace output

### Other

- fix dependency tracking and not-in implication facts
- tighten predicate operator input inference
- fix metadata and json typing regressions
- document current query shape typing limits
- update behavior tests for rowset and scalar names

## 0.14.0 - 2026-03-26

### Breaking Changes

- feat(postgres)!: replace schema-management namespace with Pg.schema
- fix(database)!: remove legacy effect-db alias
- fix(database)!: remove legacy cli export and canonicalize builtin postgres types
- feat(querybuilder)!: add pipeable unique options and jsonb variants
- feat(postgres)!: move casts and db types into dedicated namespaces

### Features

- feat: add postgres schema introspection and migration CLI
- feat(database): add rename-aware schema sync and migration lifecycle
- feat(database): rename cli to effectdb
- feat(querybuilder): add ddl query builders
- feat(querybuilder): add first-class postgres scalar constructors
- feat(querybuilder): add sized postgres char and varchar constructors
- feat(querybuilder): add array column constructors
- feat(querybuilder): support nullable array elements
- feat(querybuilder): add implication-aware predicate reasoning
- feat(database): inline single-column constraints in pulled schemas
- feat(querybuilder): add bound column branding
- feat(querybuilder): specialize dialect query implementations
- feat(querybuilder): preserve inline column brands in table schemas
- feat(postgres): support table-scoped check and index predicates
- feat(postgres): expose json.delete on plain json values

### Fixes

- fix(postgres-cli): preserve exported tables during discovery
- fix(cli): ignore managed migration tables during postgres sync
- fix(postgres-cli): recognize class table declarations during discovery
- fix(postgres-cli): reject unsupported postgres index operator classes
- fix(postgres-cli): reject unsupported postgres index collations
- fix(postgres-cli): introspect postgres nulls-not-distinct uniques
- fix(postgres-cli): allow class pulls to inline default primary keys
- fix(postgres-cli): reject non-canonical source discovery shapes
- fix(postgres-cli): apply source filters during schema sync
- fix(types): accept full query plans in renderers and executors
- fix(release): fallback missing changelog section labels
- fix(database): round-trip jsonb columns and fk-heavy pulls
- fix(database): use canonical import names in pulled schemas
- fix(database): normalize ddl expression comparisons
- fix(database): normalize postgres builtin scalar types
- fix(database): round-trip sized postgres char and varchar columns
- fix(workspace): repoint package aliases after monorepo split
- fix(database): emit configured numeric columns during pull
- fix(database): preserve pulled postgres default and jsonb predicate types
- fix(query): correct join nullability narrowing
- fix(querybuilder): preserve schema-scoped sequences in nextVal
- fix(database): canonicalize quoted array builtin types
- fix(database): order pulled tables by dependency

### Refactors

- refactor: move sql qb sources into packages layout
- refactor(database): split postgres schema commands into public modules
- refactor(querybuilder): simplify boolean normalization helpers
- refactor(querybuilder): streamline predicate context analysis

### Docs

- docs(workspace): refresh root README for monorepo layout
- docs(readme): expand implication-aware examples
- docs(readme): add shared example schema for docs
- docs(readme): inline example setup in snippets
- docs(readme): refresh README examples and references
- docs(readme): tighten quick-start example
- docs(readme): improve flow and implication examples
- docs(readme): document postgres namespaces and column branding

### Tests

- test(integration): add live postgres cli workflow coverage
- test(postgres-cli): cover destructive pushes and source mismatch failures
- test(postgres-cli): cover discovery shapes and migration edge cases
- test(postgres-cli): cover rich postgres schema round-trips
- test(postgres-cli): cover unsupported postgres index collations
- test(postgres-cli): cover composite foreign keys and nulls-not-distinct uniques
- test(postgres-cli): cover enum and check-expression pull failures
- test(postgres-cli): cover pull rewrites and expression failures
- test(postgres-cli): cover safe mode drift and pull idempotence
- test(postgres-cli): cover destructive migration generation
- test(postgres-cli): cover config errors, scoping, and enum drift
- test(types): align runtime suites with repo-wide tsgo
- test(database): cover rename-aware sync and migration lifecycle
- test(database): update canonical ddl builder coverage
- test(database): cover builtin postgres scalar round-trips
- test(database): stabilize postgres cli integration fixtures
- test(public): realign json mutation expectation
- test(querybuilder): simplify standalone expression type assertions
- test(querybuilder): relax source availability assertions
- test(querybuilder): refresh branding and cross-cutting fixtures
- test(querybuilder): update json delete docs example
- test(postgres-cli): relax brittle pull round-trip assertions
- test(types): fix json mutation expect-error placement

### CI

- ci: build before running tests in github actions
- ci: publish workspace packages from package dirs
- ci: publish only on tag pushes

## 0.13.0 - 2026-03-23

### Breaking Changes

- feat(api)!: move json helpers under Function namespaces
- feat(api)!: move scalar helpers under Function namespaces
- feat(column)!: require expressions for default and generated
- fix(table)!: require expressions for check constraints

### Fixes

- fix(release): use personal git identity
- fix(release): fall back to release commits when tags are missing

### Docs

- docs(readme): add postgres functions and defaults note
- docs(readme): add shaping results imports
- docs(readme): restructure intro and refresh examples
- docs(readme): document table options and check constraints

## 0.12.3 - 2026-03-21

### Breaking Changes

- feat(query)!: add schema-free implication typing and derived tables
- feat(query)!: add dialect-aware coercion guards for operators
- feat(table)!: split postgres and mysql table namespaces
- feat(query)!: replace insert helpers with composable values sources
- feat(query)!: remove insertUnnest helper
- feat(api)!: remove root exports in favor of dialect entrypoints
- feat(api)!: move shared core modules into internal
- refactor(api)!: rename dialect modules to lowercase
- feat(api)!: remove root export map
- feat(query)!: simplify insert source composition
- feat(executor)!: simplify dialect executor construction
- feat(runtime)!: normalize executor outputs and enforce runtime schemas
- feat(query)!: replace hasDefault with default helper

### Features

- feat(mysql): add mysql errors and rename modules snake_case
- feat(query): add read predicate builders and rendering
- feat(query): add common table expressions
- feat(query): add mutation statements and returning
- feat(query): add pagination, set ops, joins, windows, and ddl
- feat(query): add correlated sources and statement clauses
- feat(query): add data-modifying ctes and transaction helper
- feat(executor): add savepoint helper
- feat(query): add remaining read predicates and simple case
- feat(query): expand dialect datatype witnesses and runtime mapping
- feat(datatypes): model broader dialect catalogs
- feat(datatypes): model structured types and coercion
- feat(json): add postgres json operators and typed manipulation
- feat(table): add schema-qualified table namespaces
- feat(query): add truncate merge and transaction statements
- feat(query): add insert sources and conflict helpers
- feat(query): add standalone sources and quantified subqueries
- feat(query): add distinct on support
- feat(query): add curried aliases and preserve literal outputs
- feat(query): add curried cte source helpers
- feat(postgres): add function namespace for typed SQL expressions
- feat(release): use changelog section as GitHub release body

### Fixes

- fix(integration): run Bun tests by explicit path
- fix(integration): extend live database timeouts

### Refactors

- refactor(datatypes): derive coercion from family specs
- refactor(predicate): rewrite implication analysis around a stack walk
- refactor(modules): use js-relative specifiers across source files
- refactor(modules): split public and internal surfaces

### Docs

- docs: expand README with type-safety and query return examples
- docs(readme): document derived tables and type-driven queries
- docs(readme): document extended read predicates
- docs(readme): document common table expressions
- docs(readme): document pagination, set ops, joins, windows, and ddl
- docs(readme): document correlated sources and statement clauses
- docs(readme): document data-modifying ctes and transactions
- docs(readme): restructure guide around type safety
- docs: add AGENTS instructions
- docs(readme): add semantic SQL hook and native-preview commands
- docs(readme): update package layout docs
- docs(readme): strengthen proof-oriented examples
- docs(readme): align examples with the new query surface
- docs(readme): show dialect mismatch at executor boundary
- docs(readme): fix json mutation example semantics
- docs(readme): make predicate narrowing example self-contained
- docs(readme): use pipe style in mutation examples
- docs(readme): document onboarding and error handling
- docs(readme): refresh schema integration and package usage
- docs(readme): use pipe style in returning examples
- docs(readme): align guide examples with current query api
- docs(readme): add npm install commands

### Tests

- test(mutations): cover json mutation compatibility
- test(json): add exact mutation render coverage
- test: harden json and type coverage
- test: split query coverage and centralize assertions
- test(json): add reusable path object coverage
- test(integration): add docker-backed database coverage

### Build

- build(package): define npm publish layout for 0.12.3

### CI

- ci: add github actions workflow for tests and build

### Chores

- chore(types): switch typecheck to tsgo and trim depth-heavy tests

### Other

- Bootstrap effect-db with typed SQL core and dialect renderers
- Rename package to effect-qb and tighten query type semantics
- Implement predicate analysis and Postgres error normalization
