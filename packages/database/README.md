# effect-db

Use `effectdb` to review PostgreSQL schema changes, generate SQL migrations,
and check whether a database matches your declarations and migration history.
You can also [compare snapshots offline](#compare-snapshots-offline) or
[inspect a plan in TypeScript](#inspect-a-plan-in-typescript).

## Install

```sh
bun add effect-db effect-qb effect @effect/platform-node @effect/sql-pg
```

The CLI requires Node.js 22.12 or later for the native Oxc parser. Keep
platform-specific optional dependencies enabled when installing. Use stable
Effect `>=4.0.0 <5.0.0` and match your Effect package versions. Check the Node
version required by your chosen Effect packages.

## Configure the project

Create `effectdb.config.ts` and set `DATABASE_URL` in the environment.
Use `filter.schemas` to limit the objects under review, especially when
multiple applications share a database.

```ts
import { defineConfig } from "effect-db"

export default defineConfig({
  dialect: "postgres",
  db: { urlEnv: "DATABASE_URL" },
  source: { include: ["src/**/*.schema.ts"] },
  filter: { schemas: ["shop"] },
  migrations: { dir: "migrations", table: "effect_qb_migrations" },
  safety: { nonDestructiveDefault: true }
})
```

The CLI resolves source globs and the migrations directory relative to the
config file. Choose a Node.js version that can import your config and
declaration modules directly. On Node 22.12, loading these `.ts` files requires
`--experimental-strip-types`. Keep them free of startup side effects.
Use `--config` to load a different config.

## Declare PostgreSQL objects

Place each declaration at the top level of a matching file such as
`src/shop.schema.ts`. Here a domain checks quantities, a sequence assigns
IDs, and a view exposes large orders as a typed read source.

```ts
import { Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const shop = Pg.Schema.make("shop")
const quantity = shop.domain("quantity", Column.int(), value => Query.gt(value, 0))
const ids = shop.sequence("order_ids", { start: 1000 })

export const orders = shop.table("orders", {
  id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(ids)), Column.primaryKey),
  units: quantity.column()
})

export const largeOrders = shop.view("large_orders", Query.select({
  id: orders.id, units: orders.units
}).pipe(Query.from(orders), Query.where(Query.gt(orders.units, 100))))
```

- **Domains** share the base column's codec across uses. Pass
  `{ managed: false }` as the fourth argument to reference an external
  domain. Altering checks, defaults or nullability can require validation
  of existing data and needs `--allow-destructive`. Changing the base type
  requires a manual migration.
- **Sequences** are managed when declared. Use `{ managed: false }` to
  reference one owned elsewhere. Changing `start` leaves the current counter
  in place. Live inspection excludes column-owned and extension-owned
  sequences and marks observed standalone sequences as unmanaged.
- **Views** require a complete read query. Pass `{ materialized: true }` as
  the third argument for a materialized view. Replacing an ordinary view
  requires `--allow-destructive` and a compatible projection. Manage
  materialized view changes, refreshes and view drops with explicit SQL.
  An omitted declaration never causes a view drop.

Review proposed drops of undeclared tables and enums within your filters.
Removing a domain or sequence declaration leaves the object in place on a
live database. An offline baseline taken from **source** can record managed
domains and sequences. Removing those declarations can produce destructive
drop operations when comparing against that baseline.

To work from an existing database, preview `effectdb pull --dry-run` before
running `effectdb pull` to update source files. Name new views and external
sequences explicitly in `filter.tables` to include them in pull. A pulled
`Pg.View.fromSql` describes SQL and dependencies. Use a typed query to make
it a selectable source. Pull preserves existing typed view declarations.

For PostgreSQL text search, pgvector, PostGIS, ltree, hstore and citext,
`pull` imports only the modules used in each generated file. For example,
an embedding stored as `tools.vector(3)` becomes `Vector.make("tools").column(3)`
with an import from `effect-qb/postgres/vector`. A quoted schema like
`"My.Tools".vector(3)` becomes `Vector.make("My.Tools").column(3)`. The dot
belongs to the schema name. Pull checks type ownership in the database,
uses custom columns for unknown types and leaves installation to your migrations.

Run `effectdb push --dry-run` after a pull. An unchanged schema should report
`planned changes: none`.

Pull can keep a table's existing export after a rename when exactly one
source table and one database table share the same definition. If you also
plan to change the columns, constraints or indexes, pull the rename first.
Otherwise pull can keep the old declaration and add a new one.

## Review a change

```sh
effectdb push --dry-run --format json
effectdb migrate generate --dry-run
```

Both commands compare the live schema with local declarations. The first
shows the plan for direct application. The second previews the changes that
would go into a migration file. Without `--dry-run`, `push` applies selected
SQL directly, bypassing migration history, and `migrate generate` writes a
numbered SQL file. Choose one workflow for a given change.

Plans order prerequisites before their dependents, including types and
sequences before tables, referenced keys before foreign keys, and relations
before views. For a cycle between new tables, the planner creates the
tables first and adds the cyclic foreign keys afterward.

JSON reports contain `version`, `dialect`, an ordered `changes` array, and
`selected` and `skipped` arrays of change IDs. Inspect these fields on each
change before applying it.

| Field | What to review |
| --- | --- |
| `kind`, `object`, `before`, `after` | Which declaration changes and how |
| `dependencies`, `blockedBy` | Prerequisite IDs and the ones blocking default selection |
| `safe`, `destructive`, `risks` | Default eligibility, possible data loss, scans, rewrites and validation |
| `lock`, `transaction` | Estimated lock strength and whether the operation needs a transaction boundary or manual work |
| `sql`, `reversible`, `rollbackSql` | Available forward and inverse SQL |

By default the CLI selects only safe executable changes. Even a safe change
may acquire a strong lock. Review every skipped change before adding
`--allow-destructive` to `push` or `migrate generate`. That flag includes
all executable changes, including those that can lose data. Manual changes
stay excluded. If you add a label to an existing enum and then use it in a
write, apply the addition in a separate batch and let it commit first.
Splitting the SQL across two files in one transaction is insufficient.

## Compare snapshots offline

```sh
effectdb snapshot --out before.json
effectdb snapshot --source --out desired.json
effectdb diff before.json desired.json --format json
effectdb migrate generate --from before.json --name orders --dry-run --format json
```

Only the first command needs a database connection. A snapshot records
versioned schema metadata, including SQL expressions and view definitions.
It omits table data, current sequence counters and the configured migration
ledger. Treat snapshots as trusted project inputs. Omit `--out` for stdout.
Existing files are never overwritten.

PostgreSQL can report `lower(label)` as `lower(label::text)` for a
`varchar` column. The planner treats these forms as equivalent for built-in
text functions. If your search path exposes a custom overload such as
`lower(varchar)`, take a fresh database snapshot. It records the overload
so the offline comparison keeps the cast significant.

`diff` plans the transition from the first snapshot to the second.
`migrate generate --from` compares the saved baseline with **current local
declarations**. Remove `--dry-run` to write the migration. Neither `--source`
nor `--from` can be combined with `--url`.

## Verify and apply migrations

Set `EFFECTDB_DISPOSABLE_URL` to a separate, empty PostgreSQL database for
replay. You can also provide `--disposable-url` to `migrate verify`.

```sh
effectdb migrate verify --format json
effectdb migrate verify --rollback --format json
```

Verification executes all migrations, checks the resulting schema against
your declarations and rolls back the verification transaction. Use only
trusted scripts on a disposable server because SQL can have external effects.
Replay uses a single transaction, so it cannot verify a sequence that needs
a commit between adding an enum label and using it.
The optional `--rollback` run also executes every down script in reverse
order and checks for leftover relations, types and functions after removing
the ledger. Every file needs a down script for that run. Empty schema
namespaces may remain during this check.

After reviewing the migration and confirming the configured destination,
apply it and check the resulting database.

```sh
effectdb migrate status
effectdb migrate up
effectdb check --format json
```

`check` reads the live schema and migration history without creating or
updating the ledger. Its `ledger` report lists pending files, orphaned
records, missing or mismatched checksums and out-of-order migrations.
Both `check` and `migrate verify` exit with **0** for a match, **2** for
drift, and **1** for an operational error. `diff` reports differences
without failing on drift.

### Rollback and recovery

Preview `effectdb migrate down --steps 1 --dry-run` before removing
`--dry-run` to reverse the latest applied migration. Generated migrations
include a down section when the selected operations have inverse SQL.
Newly created schema namespaces are left in place because they may have
existed before the migration. Reversing DDL cannot restore deleted data.
Keep a backup for destructive changes and direct pushes.

Use `effectdb migrate repair --dry-run` to review orphaned ledger entries.
Running it without `--dry-run` removes those records. Reconcile actual
schema differences and investigate changed migration files separately.

### Authored SQL migrations

Use versioned SQL for extensions, functions, triggers, roles, grants,
row-level security policies and changes marked for manual review.

```sh
effectdb migrate new --name access_rules --up-file access.up.sql --down-file access.down.sql
```

This validates PostgreSQL syntax and creates the next numbered file offline.
The down file is optional. Leave transaction control to the runner, which
commits the SQL and ledger entries together. The CLI uses `libpg-query`
internally to handle quoted semicolons and procedural bodies.

## Inspect a plan in TypeScript

Use the catalog module to read the same snapshot format as the CLI.
The TypeScript planner takes the desired model first and the observed
baseline second.

```ts
import * as Effect from "effect/Effect"
import * as Catalog from "effect-db/postgres/catalog"
import { planPostgresSchemaDiff } from "effect-db/postgres/push"

export const review = (before: string, desired: string) =>
  Effect.gen(function*() {
    const observed = Catalog.toModel(yield* Catalog.decodeEffect(before))
    const target = Catalog.toModel(yield* Catalog.decodeEffect(desired))
    return {
      dependencies: Catalog.dependencies(target),
      plan: planPostgresSchemaDiff(target, observed)
    }
  })
```

`Catalog.decodeEffect` checks the snapshot structure and parses embedded
SQL. `Catalog.decode` validates the snapshot synchronously without parsing SQL.
To save a model use `Catalog.encode(Catalog.fromModel(model))`.
`Catalog.graph(model)` returns an Effect graph with edges from each object
to its prerequisites. External dependencies remain visible in the graph.

## CLI and runtime services

Library imports use individual, unminified ES modules. Only the `effectdb` CLI
is bundled and minified. Both include separate maps to the packaged TypeScript
sources. Use `NODE_OPTIONS=--enable-source-maps effectdb check` to see TypeScript
locations in CLI stack traces.

Use `--wizard` for guided flag selection. Review the generated command before
confirming it. Prefer environment variables for connection URLs. Operational
logs go to stderr and default to `info`. Use `--log-level debug` for config
diagnostics or `--log-level none` to suppress logs. Reports go to stdout.

The CLI obtains file-system, path and terminal services from
`@effect/platform-node`. Core workflows export Effect variants so other
runtimes can provide those services. Promise APIs use Node.js services.
