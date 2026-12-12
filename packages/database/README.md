# effect-db

`effect-db` is the Postgres schema tooling package in this workspace. It ships the `effectdb` binary.

## Install

```sh
bun add effect-db effect
```

Requires stable Effect `>=4.0.0 <5.0.0`. Match `@effect/platform-node`,
`@effect/platform-node-shared`, and `@effect/sql-pg` to your Effect version.

PostgreSQL migration scripts use `libpg-query` to find statement boundaries,
including quoted semicolons and procedural bodies. It is an internal runtime
dependency of `effect-db`, not a peer or a dependency of `effect-qb`. Statements
and the migration ledger run in the existing migration transaction.

## Config

Use `effectdb.config.ts` and import `defineConfig` from `effect-db`:

```ts
import { defineConfig } from "effect-db"

export default defineConfig({
  dialect: "postgres",
  db: {
    url: process.env.DATABASE_URL
  },
  source: {
    include: ["src/**/*.ts"]
  },
  migrations: {
    dir: "migrations",
    table: "effect_qb_migrations"
  },
  safety: {
    nonDestructiveDefault: true
  }
})
```

## CLI

```sh
effectdb push
effectdb pull
effectdb migrate generate
effectdb migrate up
```

Add `--wizard` for guided flag selection, for example `effectdb push --wizard`
or `effectdb migrate generate --wizard`. Review the generated command before
accepting the final run prompt. Declining or cancelling does not execute it.
The wizard uses the same command handlers and safety checks as direct invocation;
`--allow-destructive` remains opt-in. Select `--dry-run` to preview push/pull plans.
Prefer a config file or `DATABASE_URL` over entering credentials with `--url`:
the wizard displays ordinary string flags in its generated command.

`effectdb` uses Effect CLI's global `--log-level` flag. Operational logs are
written to stderr and default to `info`; use `--log-level debug` for config
diagnostics or `--log-level none` to suppress logs. Plans and status
output remain on stdout.

Pull plans report a concrete foreign-key cycle for each cyclic dependency group,
including the source and referenced columns. These are diagnostic examples, not
an exhaustive list of cycles; they do not change declaration ordering or apply policy.

## Runtime services

The CLI obtains file-system, path, crypto, and terminal capabilities from
`@effect/platform-node`. The core workflows also export `*Effect` variants that
accept the corresponding Effect Platform services, so another runtime can
provide its own implementations. Existing Promise APIs remain Node-backed for
compatibility.

## Operational Notes

`effectdb` manages canonical table and enum declarations, not the entire Postgres catalog.

### Rollback

- Use `effectdb migrate down --steps N` for recent migration files that were already applied.
- If the change was generated with `push`, prefer restoring from backup before replaying migrations.
- `down` only replays the migration history that `effectdb` knows about; it does not reconstruct data that was removed from the database.

### Destructive Changes

- Review `effectdb push --dry-run` output before applying schema changes.
- Use `--allow-destructive` only when you have a backup or a separate recovery path.
- Treat column drops, type changes, and table rewrites as manual operations when the resulting data loss matters.

### Recovery

- If migration bookkeeping gets out of sync, use `effectdb migrate repair`.
- If the database schema drifted outside of migrations, reconcile the drift first, then regenerate or repair migration state.
- After a bad deployment, restore the database, then bring the migration history back in sync before resuming normal deploys.

### SQL-managed PostgreSQL Objects

Put views, roles and grants, row-level security policies, triggers, functions,
and extensions in versioned SQL migrations. Import the scripts with:

```sh
effectdb migrate new --name ledger_security --up-file ledger.up.sql --down-file ledger.down.sql
effectdb migrate up
```

The command validates PostgreSQL syntax and creates the next numbered migration
without connecting to the database. Use `effectdb migrate down --steps 1` if you
provided a down script. The migration runner commits the SQL and its ledger
entry in the same transaction. Leave transaction control to the runner in both
up and down scripts. Use migration files for these objects because
`pull`, `push`, and `migrate generate` diff canonical schema declarations.
