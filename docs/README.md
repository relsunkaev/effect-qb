# Documentation

Start with the [main guide](../README.md) for installation, table definitions,
query construction, execution, and recipes. The documents below cover narrower
topics; they are not required reading before your first query.

## Using effect-qb

- [Query playground](../playground/README.md) lets you edit examples and
  compare SQL, bindings and decoded samples across three dialects.
- [Relationships](relations.md) reuses join conditions in filters and selections.
- [Query linting](query-lint.md) flags unordered pages and unbounded writes.
- [Driver conformance](driver-conformance.md) checks a configured executor on a
  disposable database.
- [Query compilation](query-compilation.md) covers reusable statements, plan
  analysis, typed rows and execution policies.
- [Optional joined rows](../README.md#column-selection-and-optional-groups) combines
  Effect’s `Struct` functions with a non-nullable presence column.
- [Database errors](database-errors.md) covers cross-engine predicates and
  opt-in normalization of transaction failures.
- [Bulk writes and aggregates](bulk-and-aggregates.md) streams PostgreSQL inserts,
  updates rows on conflict and builds a report with ordered collections.
- [PostgreSQL COPY](postgres-copy.md) streams rows through a COPY-capable driver.
- [Case-insensitive text](postgres-citext.md) preserves spelling while comparing
  values and enforcing uniqueness with PostgreSQL citext.
- [Vector search](postgres-vector.md) orders embeddings by distance with pgvector.
- [Full-text search](postgres-full-text.md) indexes documents and ranks matches.
- [PostGIS](postgres-postgis.md) finds nearby locations and works with spatial data.
- [Hierarchical paths](postgres-ltree.md) finds ancestors and descendants with ltree.
- [Key-value pairs](postgres-hstore.md) reads and updates hstore entries.
- [PostgreSQL JSON Schema checks](postgres-json-schema.md) explains how to review
  generated constraints and handle lossy conversions.
- [PostgreSQL extensions](postgres-extensions.md) shows how to use and define
  SQL types, operators, scalar functions and aggregates.
- [PostgreSQL schema management](../packages/database/README.md) covers
  schema snapshots, change plans, drift detection and migration replay.
- [SQLite on Node.js](sqlite-node.md): client setup, runtime requirements, and
  streaming limits.
- [JSON transport](json-transport.md): stored values, driver representations,
  and custom value mappings.
- [Opt-in schema compilation](schema-compilation.md): when to try the unstable
  compiler and how to measure it on your own schemas.

## Support and design contracts

These explain the supported boundaries. Use the main guide's examples for the
current public API.

- [Portable authoring](standard-dialect-spec.md).
- [Dialect coercion](dialect-coercion-contract.md).
- [Numeric division and casts](numeric-division-contract.md).

## Maintaining the repository

- [SQL foundation acceptance criteria](foundations.md) and release evidence.
- Implementation owners: [query DSL](dsl-ownership.md),
  [renderers](renderer-ownership.md), and [datatypes](datatype-ownership.md).
- [Release workflow](releases.md): preparation versus publication.
- [TypeScript compiler API evaluation](typescript-compiler-api.md): why runtime
  source discovery and workspace typechecking use different tools.
- [Contributing and local checks](../CONTRIBUTING.md).

## Historical migration and evaluation notes

These retain the decisions and version-specific evidence from earlier work.
Their snippets and dependency versions are not the current installation guide.

- [Migration to 0.23](migration-0.23.md).
- Effect v4: [opportunities](effect-v4-opportunities.md),
  [schema model](effect-v4-schema-model.md), and [schema optics](effect-v4-schema-optics.md).
- [Older standard-namespace proposal](standard-namespace.md) and its
  [query example](examples/standard-query.ts).
