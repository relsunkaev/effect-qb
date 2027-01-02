import * as StdRoot from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Vector from "effect-qb/postgres/vector"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { execPostgres, runPostgres, withPostgresLock } from "./helpers.ts"

const repoRoot = process.cwd()
const cliEntry = join(repoRoot, "packages", "database", "dist", "cli.js")
const nodePath = Bun.which("node")
if (nodePath === null) {
  throw new Error("Node.js is required for effect-db CLI integration tests")
}
const postgresUrl = "postgres://effect_qb:effect_qb@127.0.0.1:55432/effect_qb_test"

test("postgres cli migrates procedural scripts atomically and rolls back every statement", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    const config = configFile(workspace)
    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)
    const directory = join(workspace, "migrations")
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, "0001_procedural.sql"), `-- effect-db:up
-- é😀; byte offsets must not become JavaScript indexes
DO $body$ BEGIN
  -- effect-db:down
  INSERT INTO "${schemaName}".users (id, email) VALUES ('first', 'é😀;quoted');
END $body$;
CREATE FUNCTION "${schemaName}".label() RETURNS text LANGUAGE SQL
BEGIN ATOMIC SELECT 'function;body'; END;
INSERT INTO "${schemaName}".users (id, email) VALUES ('second', "${schemaName}".label());
-- effect-db:down
DELETE FROM "${schemaName}".users WHERE id IN ('first', 'second');
DROP FUNCTION "${schemaName}".label();
`)
    const up = await runCli("migrate", "up", "--config", config)
    expect(up.exitCode, up.stdout + up.stderr).toBe(0)
    expect(await execPostgres(`select email from "${schemaName}".users order by id`))
      .toEqual([{ email: "é😀;quoted" }, { email: "function;body" }])
    await writeFile(join(directory, "0002_failure.sql"), `
CREATE TABLE "${schemaName}".must_rollback (id integer);
INSERT INTO "${schemaName}".users (id, email) VALUES ('third', 'must rollback');
SELECT 1 / 0;
`)
    const failure = await runCli("migrate", "up", "--config", config)
    expect(failure.exitCode).not.toBe(0)
    expect(await execPostgres(`select to_regclass($1) as relation`, [`${schemaName}.must_rollback`]))
      .toEqual([{ relation: null }])
    expect(await execPostgres(`select id from "${schemaName}".users order by id`))
      .toEqual([{ id: "first" }, { id: "second" }])
    expect(await execPostgres(`select name from "${schemaName}".effect_qb_migrations order by id`))
      .toEqual([{ name: "0001_procedural.sql" }])

    await writeFile(join(directory, "0002_failure.sql"), `
CREATE TABLE "${schemaName}".must_rollback (id integer);
COMMIT;
SELECT 1 / 0;
`)
    const rejectedBoundary = await runCli("migrate", "up", "--config", config)
    expect(rejectedBoundary.exitCode).not.toBe(0)
    expect(await execPostgres(`select to_regclass($1) as relation`, [`${schemaName}.must_rollback`]))
      .toEqual([{ relation: null }])
    expect(rejectedBoundary.stderr).toContain("manage transaction boundaries")

    await rm(join(directory, "0002_failure.sql"))
    const down = await runCli("migrate", "down", "--config", config, "--steps", "1")
    expect(down.exitCode, down.stdout + down.stderr).toBe(0)
    expect(await execPostgres(`select id from "${schemaName}".users`)).toEqual([])
    expect(await execPostgres(`select name from "${schemaName}".effect_qb_migrations`)).toEqual([])
    expect(await execPostgres(`select to_regprocedure($1)::text as function`, [`${schemaName}.label()`]))
      .toEqual([{ function: null }])
    await rm(join(directory, "0001_procedural.sql"))

    await writeFile(join(directory, "0002_unsafe_down.sql"), `-- effect-db:up
CREATE TABLE "${schemaName}".must_remain (id integer);
-- effect-db:down
DROP TABLE "${schemaName}".must_remain;
COMMIT;
SELECT 1 / 0;
`)
    const upWithInvalidDown = await runCli("migrate", "up", "--config", config)
    expect(upWithInvalidDown.exitCode, upWithInvalidDown.stdout + upWithInvalidDown.stderr).toBe(0)
    const blockedDown = await runCli("migrate", "down", "--config", config)
    expect(blockedDown.exitCode).not.toBe(0)
    expect(blockedDown.stderr).toContain("manage transaction boundaries")
    expect(await execPostgres("select to_regclass($1) is not null as present", [`${schemaName}.must_remain`]))
      .toEqual([{ present: true }])
    expect(await execPostgres(`select name from "${schemaName}".effect_qb_migrations`))
      .toEqual([{ name: "0002_unsafe_down.sql" }])
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli versions and rolls back SQL-managed views, grants, RLS, triggers and extensions", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  const config = configFile(workspace)
  const schema = `"${schemaName}"`
  const role = `"${schemaName}_reader"`
  const upFile = join(workspace, "objects.up.sql")
  const downFile = join(workspace, "objects.down.sql")
  try {
    // Node skips beforeExit on forced exit, even when the shutdown race doesn't reproduce.
    await appendFile(config, `
process.once("beforeExit", (code) => {
  if (code !== 0) console.error("beforeExit", code)
})
`)
    const invalid = join(workspace, "invalid.sql")
    await writeFile(invalid, "BEGIN; SELECT 1; COMMIT;")
    const invalidResult = await runCli("migrate", "new", "--config", config, "--name", "invalid", "--up-file", invalid)
    expect(invalidResult.exitCode).toBe(1)
    expect(invalidResult.stdout).toBe("")
    expect(invalidResult.stderr).toContain("manage transaction boundaries")
    expect(invalidResult.stderr).toContain("beforeExit 1")
    await writeFile(invalid, "-- effect-db:down\nSELECT 1;")
    const reservedMarker = await runCli("migrate", "new", "--config", config, "--name", "invalid", "--up-file", invalid)
    expect(reservedMarker.exitCode).toBe(1)
    expect(reservedMarker.stdout).toBe("")
    expect(reservedMarker.stderr).toContain("beforeExit 1")
    expect(reservedMarker.stderr).toContain("reserved effect-db migration marker")

    await writeFile(upFile, `
CREATE SCHEMA ${schema};
CREATE TABLE ${schema}.users (id text PRIMARY KEY, email text NOT NULL);
CREATE ROLE ${role};
GRANT USAGE ON SCHEMA ${schema} TO ${role};
GRANT SELECT ON ${schema}.users TO ${role};
ALTER TABLE ${schema}.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_users ON ${schema}.users FOR SELECT TO ${role} USING (id <> 'private');
CREATE FUNCTION ${schema}.normalize_email() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- effect-db:up
  NEW.email = lower(NEW.email);
  RETURN NEW;
END
$$;
CREATE TRIGGER normalize_email BEFORE INSERT ON ${schema}.users
FOR EACH ROW EXECUTE FUNCTION ${schema}.normalize_email();
CREATE VIEW ${schema}.user_directory WITH (security_invoker = true) AS SELECT email FROM ${schema}.users;
GRANT SELECT ON ${schema}.user_directory TO ${role};
CREATE EXTENSION hstore WITH SCHEMA ${schema};
INSERT INTO ${schema}.users VALUES ('public', 'Reader@Example.com'), ('private', 'Private@Example.com');
`)
    await writeFile(downFile, `
DROP VIEW ${schema}.user_directory;
DROP TRIGGER normalize_email ON ${schema}.users;
DROP FUNCTION ${schema}.normalize_email();
DROP POLICY visible_users ON ${schema}.users;
DROP TABLE ${schema}.users;
DROP EXTENSION hstore;
DROP SCHEMA ${schema} CASCADE;
DROP ROLE ${role};
`)
    // Use the public ledger so rollback can remove the schema owned by the script.
    await writeFile(config, renderSchemaSource(schemaName, { migrationsTable: `${schemaName}_ledger` }))
    const created = await runCli("migrate", "new", "--config", config, "--name", "database objects", "--up-file", upFile, "--down-file", downFile)
    expect(created.exitCode, created.stdout + created.stderr).toBe(0)
    const migration = join(workspace, "migrations", "0001_database_objects.sql")
    expect(await readFile(migration, "utf8")).toContain("-- effect-db:down\nDROP VIEW")

    const applied = await runCli("migrate", "up", "--config", config)
    expect(applied.exitCode, applied.stdout + applied.stderr).toBe(0)
    expect(await execPostgres(`SELECT email FROM ${schema}.user_directory ORDER BY email`))
      .toEqual([{ email: "private@example.com" }, { email: "reader@example.com" }])
    const readerRows = await runPostgres(Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql.unsafe(`SET LOCAL ROLE ${role}`)
        return yield* sql.unsafe(`SELECT email FROM ${schema}.user_directory`)
      }))
    }))
    expect(readerRows).toEqual([{ email: "reader@example.com" }])
    expect(await execPostgres(
      "SELECT policyname, roles FROM pg_policies WHERE schemaname = $1",
      [schemaName]
    )).toEqual([{ policyname: "visible_users", roles: [`${schemaName}_reader`] }])
    expect(await execPostgres("SELECT has_table_privilege($1, $2, 'SELECT') AS granted", [`${schemaName}_reader`, `${schemaName}.user_directory`]))
      .toEqual([{ granted: true }])
    expect(await execPostgres("SELECT extname FROM pg_extension WHERE extname = 'hstore'"))
      .toEqual([{ extname: "hstore" }])

    const reverted = await runCli("migrate", "down", "--config", config, "--steps", "1")
    expect(reverted.exitCode, reverted.stdout + reverted.stderr).toBe(0)
    expect(await execPostgres("SELECT to_regnamespace($1)::text AS schema", [schemaName])).toEqual([{ schema: null }])
    expect(await execPostgres("SELECT rolname FROM pg_roles WHERE rolname = $1", [`${schemaName}_reader`])).toEqual([])
    expect(await execPostgres("SELECT extname FROM pg_extension WHERE extname = 'hstore'")).toEqual([])
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await execPostgres(`DROP ROLE IF EXISTS ${role}; DROP TABLE IF EXISTS "${schemaName}_ledger"`).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

const randomId = () => Math.random().toString(36).slice(2, 10)

type ConfigOptions = {
  readonly databaseUrl?: string
  readonly include?: readonly string[]
  readonly exclude?: readonly string[]
  readonly filter?: {
    readonly schemas?: readonly string[]
    readonly tables?: readonly string[]
  }
  readonly migrationsDir?: string
  readonly migrationsTable?: string
  readonly nonDestructiveDefault?: boolean
}

const renderSchemaSource = (
  schemaName: string,
  options: ConfigOptions = {}
) => `
import { defineConfig } from "effect-db"

export default defineConfig({
  dialect: "postgres",
  db: {
    url: ${JSON.stringify(options.databaseUrl ?? postgresUrl)}
  },
  source: {
    include: ${JSON.stringify(options.include ?? ["schema.ts"])}${options.exclude ? `,\n    exclude: ${JSON.stringify(options.exclude)}` : ""}
  },
  filter: ${JSON.stringify({
    schemas: options.filter?.schemas ?? [schemaName],
    tables: options.filter?.tables
  })},
  migrations: {
    dir: ${JSON.stringify(options.migrationsDir ?? "migrations")},
    table: ${JSON.stringify(options.migrationsTable ?? `${schemaName}.effect_qb_migrations`)}
  },
  safety: {
    nonDestructiveDefault: ${String(options.nonDestructiveDefault ?? true)}
  }
})
`

const renderTableSource = (
  schemaName: string,
  tableFields = `  id: C.text(),
  email: C.text()`
) => `
import * as Pg from "effect-qb/postgres"
import { Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make(${JSON.stringify(schemaName)})

const users = db.table("users", {
${tableFields}
}).pipe(
  Table.primaryKey((table) => table.id)
)

export { users }
`

const makeWorkspace = async (
  tableFields?: string,
  databaseUrl?: string
) => {
  const workspace = await mkdtemp(join(repoRoot, "test/.tmp-postgres-cli-"))
  const schemaName = `cli_it_${randomId()}`
  await writeFile(join(workspace, "effectdb.config.ts"), renderSchemaSource(schemaName, {
    databaseUrl
  }))
  await writeFile(join(workspace, "schema.ts"), renderTableSource(schemaName, tableFields))
  return {
    workspace,
    schemaName
  }
}

const makeSourceWorkspace = async (
  source: string,
  databaseUrl?: string
) => {
  const workspace = await mkdtemp(join(repoRoot, "test/.tmp-postgres-cli-"))
  const schemaName = `cli_it_${randomId()}`
  await writeFile(join(workspace, "effectdb.config.ts"), renderSchemaSource(schemaName, {
    databaseUrl
  }))
  await writeFile(join(workspace, "schema.ts"), source.replaceAll("__SCHEMA__", schemaName).replaceAll("#postgres", "effect-qb/postgres"))
  return {
    workspace,
    schemaName
  }
}

const makeWorkspaceWithFiles = async (
  files: Readonly<Record<string, string>>,
  configOptions: ConfigOptions = {}
) => {
  const workspace = await mkdtemp(join(repoRoot, "test/.tmp-postgres-cli-"))
  const schemaName = `cli_it_${randomId()}`
  await writeFile(join(workspace, "effectdb.config.ts"), renderSchemaSource(schemaName, configOptions))
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = join(workspace, relativePath)
    await mkdir(dirname(absolutePath), { recursive: true })
    await writeFile(absolutePath, contents.replaceAll("__SCHEMA__", schemaName).replaceAll("#postgres", "effect-qb/postgres"))
  }
  return {
    workspace,
    schemaName
  }
}

const makeEmptyWorkspace = async (
  configOptions: ConfigOptions = {}
) => {
  const workspace = await mkdtemp(join(repoRoot, "test/.tmp-postgres-cli-"))
  const schemaName = `cli_it_${randomId()}`
  await mkdir(join(workspace, "src"), { recursive: true })
  await writeFile(join(workspace, "effectdb.config.ts"), renderSchemaSource(schemaName, {
    include: ["src/**/*.ts"],
    ...configOptions
  }))
  return {
    workspace,
    schemaName
  }
}

const runCli = async (...args: readonly string[]): Promise<{
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}> => {
  return withPostgresLock(async () => {
    const proc = Bun.spawn([
      nodePath,
      cliEntry,
      ...args
    ], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
      env: process.env
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited
    ])
    return {
      exitCode,
      stdout,
      stderr
    }
  })
}

const runCliUnlocked = async (...args: readonly string[]): Promise<{
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}> => {
  const proc = Bun.spawn([
    nodePath,
    cliEntry,
    ...args
  ], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ])
  return {
    exitCode,
    stdout,
    stderr
  }
}

const schemaFile = (workspace: string) => join(workspace, "schema.ts")
const configFile = (workspace: string) => join(workspace, "effectdb.config.ts")
const readSchema = (workspace: string) => readFile(schemaFile(workspace), "utf8")
const dropSchema = (schemaName: string) =>
  execPostgres(`drop schema if exists "${schemaName}" cascade`)
const listColumns = (schemaName: string, tableName: string) =>
  execPostgres(
    `select column_name
      from information_schema.columns
      where table_schema = $1 and table_name = $2
      order by ordinal_position`,
    [schemaName, tableName]
  )
const describeColumns = (schemaName: string, tableName: string) =>
  execPostgres(
    `select column_name, data_type, is_nullable, column_default, is_generated, generation_expression
      from information_schema.columns
      where table_schema = $1 and table_name = $2
      order by ordinal_position`,
    [schemaName, tableName]
  )
const listIndexes = (schemaName: string, tableName: string) =>
  execPostgres(
    `select indexname
      from pg_indexes
      where schemaname = $1 and tablename = $2
      order by indexname`,
    [schemaName, tableName]
  )
const listConstraints = (schemaName: string, tableName: string) =>
  execPostgres(
    `select c.conname, c.contype
      from pg_constraint c
      join pg_class r on r.oid = c.conrelid
      join pg_namespace n on n.oid = r.relnamespace
      where n.nspname = $1 and r.relname = $2
      order by c.conname`,
    [schemaName, tableName]
  )

const assertIdempotentPullPush = async (config: string) => {
  const secondPullDryRun = await runCli("pull", "--config", config, "--dry-run")
  expect(secondPullDryRun.exitCode, secondPullDryRun.stdout + secondPullDryRun.stderr).toBe(0)
  expect(secondPullDryRun.stderr).toContain("schema definitions are already up to date")

  const secondPull = await runCli("pull", "--config", config)
  expect(secondPull.exitCode, secondPull.stdout + secondPull.stderr).toBe(0)
  expect(secondPull.stderr).toContain("schema definitions are already up to date")

  const pushDryRun = await runCli("push", "--config", config, "--dry-run")
  expect(pushDryRun.exitCode, pushDryRun.stdout + pushDryRun.stderr).toBe(0)
  expect(pushDryRun.stdout).toContain("planned changes: none")
}

test("postgres cli reports fatal failures on stderr", async () => {
  const missingConfig = join(repoRoot, "test", `missing-effectdb-${randomId()}.config.mjs`)
  const result = await runCliUnlocked("pull", "--config", missingConfig, "--dry-run")

  expect(result.exitCode, result.stdout + result.stderr).toBe(1)
  expect(result.stdout).toBe("")
  expect(result.stderr).toContain("ERROR")
  expect(result.stderr).toContain("missing-effectdb-")
})

test("postgres cli supports push pull and migrations against a live database", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const pushDryRun = await runCli("push", "--config", config, "--dry-run")
    expect(pushDryRun.exitCode, pushDryRun.stdout + pushDryRun.stderr).toBe(0)
    expect(pushDryRun.stdout).toContain(`create schema ${schemaName}`)
    expect(pushDryRun.stdout).toContain(`create table ${schemaName}.users`)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)
    expect(push.stderr).toContain("applied 2 statement(s)")

    const createdTables = await execPostgres(
      `select tablename from pg_tables where schemaname = $1 order by tablename`,
      [schemaName]
    )
    expect(createdTables).toEqual([{ tablename: "users" }])

    await execPostgres(`
      alter table "${schemaName}"."users" add column "name" text;
      create index "users_email_idx" on "${schemaName}"."users" ("email");
    `)

    const pullDryRun = await runCli("pull", "--config", config, "--dry-run")
    expect(pullDryRun.exitCode, pullDryRun.stdout + pullDryRun.stderr).toBe(0)
    expect(pullDryRun.stdout).toContain("update schema.ts")

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stderr).toContain("updated 1 file(s)")

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`name: Column.text().pipe(Column.nullable)`)
    expect(pulledSchema).toContain(`users_email_idx`)
    expect(pulledSchema).toContain(`export { users }`)

    const secondPullDryRun = await runCli("--log-level", "debug", "pull", "--config", config, "--dry-run")
    expect(secondPullDryRun.exitCode, secondPullDryRun.stdout + secondPullDryRun.stderr).toBe(0)
    expect(secondPullDryRun.stderr).toContain("schema definitions are already up to date")
    expect(secondPullDryRun.stderr).toContain("loaded database config")

    const quietPullDryRun = await runCli("--log-level", "none", "pull", "--config", config, "--dry-run")
    expect(quietPullDryRun.exitCode, quietPullDryRun.stdout + quietPullDryRun.stderr).toBe(0)
    expect(`${quietPullDryRun.stdout}\n${quietPullDryRun.stderr}`).not.toContain(
      "schema definitions are already up to date"
    )

    await writeFile(
      schemaFile(workspace),
      pulledSchema.replace(
        /(^  email: .*?,\n)/m,
        `$1  nickname: Column.text().pipe(Column.nullable),\n`
      )
    )

    const migrateGenerate = await runCli("migrate", "generate", "--config", config, "--name", "add_nickname")
    expect(migrateGenerate.exitCode, migrateGenerate.stdout + migrateGenerate.stderr).toBe(0)
    expect(migrateGenerate.stderr).toContain("wrote 0001_add_nickname.sql")

    const migrationSql = await readFile(join(workspace, "migrations", "0001_add_nickname.sql"), "utf8")
    expect(migrationSql).toContain(`alter table "${schemaName}"."users" add column "nickname" text;`)

    const migrateUp = await runCli("migrate", "up", "--config", config)
    expect(migrateUp.exitCode, migrateUp.stdout + migrateUp.stderr).toBe(0)
    expect(migrateUp.stderr).toContain("applied 1 migration(s)")

    const secondMigrateUp = await runCli("migrate", "up", "--config", config)
    expect(secondMigrateUp.exitCode, secondMigrateUp.stdout + secondMigrateUp.stderr).toBe(0)
    expect(secondMigrateUp.stderr).toContain("no pending migrations")

    const userColumns = await listColumns(schemaName, "users")
    expect(userColumns).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "name" },
      { column_name: "nickname" }
    ])

    const appliedMigrations = await execPostgres(`
      select name
      from "${schemaName}"."effect_qb_migrations"
      order by name
    `)
    expect(appliedMigrations).toEqual([
      { name: "0001_add_nickname.sql" }
    ])

    const noOpGenerate = await runCli("migrate", "generate", "--config", config)
    expect(noOpGenerate.exitCode, noOpGenerate.stdout + noOpGenerate.stderr).toBe(0)
    expect(noOpGenerate.stderr).toContain("no executable migration changes selected")
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli blocks destructive push changes unless explicitly allowed", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await writeFile(
      schemaFile(workspace),
      renderTableSource(schemaName, `  id: C.text()`)
    )

    const safePush = await runCli("push", "--config", config)
    expect(safePush.exitCode, safePush.stdout + safePush.stderr).toBe(0)
    expect(safePush.stdout).toContain(`drop column ${schemaName}.users.email`)
    expect(safePush.stderr).toContain("no executable statements selected")
    expect(safePush.stderr).toContain("skipped changes:")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" }
    ])

    const destructivePush = await runCli("push", "--config", config, "--allow-destructive")
    expect(destructivePush.exitCode, destructivePush.stdout + destructivePush.stderr).toBe(0)
    expect(destructivePush.stderr).toContain("applied 1 statement(s)")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" }
    ])
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli safe mode applies additive changes and skips destructive drift", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import * as Pg from "effect-qb/postgres"
import { Cast, Check, Index, PrimaryKey, Query as Q, Table, Type, Unique } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

export const users = db.table("users", {
  id: C.int().pipe(Pg.Column.identityByDefault),
  email: C.text(),
  nickname: C.text().pipe(C.nullable),
  displayName: C.text().pipe(C.default(Cast.to(Q.literal("guest"), Type.text()))),
  emailLower: C.text().pipe(C.generated(Pg.Function.lower(Q.column("email", Type.text()))))
}).pipe(
  PrimaryKey.make((table) => table.id).pipe(PrimaryKey.named("users_pkey")),
  Unique.make((table) => table.email).pipe(Unique.named("users_email_key")),
  Index.make((table) => table.email).pipe(Index.named("users_email_idx")),
  Check.make("users_email_check", Q.neq(Q.column("email", Type.text()), Q.literal("blocked")))
)
`)
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await writeFile(schemaFile(workspace), `
import * as Pg from "effect-qb/postgres"
import { Cast, PrimaryKey, Query as Q, Table, Type } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make(${JSON.stringify(schemaName)})

export const users = db.table("users", {
  id: C.int().pipe(Pg.Column.identityByDefault),
  email: C.text().pipe(Pg.Column.ddlType("character varying(255)")),
  nickname: C.text(),
  displayName: C.text().pipe(C.default(Cast.to(Q.literal("member"), Type.text()))),
  emailLower: C.text().pipe(C.generated(Pg.Function.upper(Q.column("email", Type.text())))),
  notes: C.text().pipe(C.nullable)
}).pipe(
  PrimaryKey.make((table) => table.id).pipe(PrimaryKey.named("users_pkey"))
)
`)

    const safePush = await runCli("push", "--config", config)
    expect(safePush.exitCode, safePush.stdout + safePush.stderr).toBe(0)
    expect(safePush.stdout).toContain(`add column ${schemaName}.users.notes`)
    expect(safePush.stderr).toContain("applied 2 statement(s)")
    expect(safePush.stdout).toContain(`drop constraint ${schemaName}.users.users_email_check`)
    expect(safePush.stdout).toContain(`drop constraint ${schemaName}.users.users_email_key`)
    expect(safePush.stdout).toContain(`drop index ${schemaName}.users.users_email_idx`)
    expect(safePush.stdout).toContain(`set default for ${schemaName}.users.displayName`)
    expect(safePush.stdout).toContain(`manual column migration required for ${schemaName}.users.email`)
    expect(safePush.stdout).toContain(`manual column migration required for ${schemaName}.users.emailLower`)
    expect(safePush.stdout).toContain(`set not null for ${schemaName}.users.nickname`)
    expect(safePush.stderr).toContain("skipped changes:")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "nickname" },
      { column_name: "displayName" },
      { column_name: "emailLower" },
      { column_name: "notes" }
    ])

    const columns = await describeColumns(schemaName, "users")
    expect(columns.find((column) => column.column_name === "email")?.data_type).toBe("text")
    expect(columns.find((column) => column.column_name === "nickname")?.is_nullable).toBe("YES")
    expect(columns.find((column) => column.column_name === "displayName")?.column_default).toContain("'member'")
    expect(columns.find((column) => column.column_name === "emailLower")?.is_generated).toBe("ALWAYS")
    expect(columns.find((column) => column.column_name === "emailLower")?.generation_expression).toContain("lower(")

    expect(await listConstraints(schemaName, "users")).toEqual([
      { conname: "users_email_check", contype: "c" },
      { conname: "users_email_key", contype: "u" },
      { conname: "users_pkey", contype: "p" }
    ])

    expect(await listIndexes(schemaName, "users")).toEqual([
      { indexname: "users_email_idx" },
      { indexname: "users_email_key" },
      { indexname: "users_pkey" }
    ])

    const secondSafePush = await runCli("push", "--config", config)
    expect(secondSafePush.exitCode, secondSafePush.stdout + secondSafePush.stderr).toBe(0)
    expect(secondSafePush.stderr).toContain("no executable statements selected")
    expect(secondSafePush.stderr).toContain("skipped changes:")
    expect(secondSafePush.stdout).toContain(`drop constraint ${schemaName}.users.users_email_check`)
    expect(secondSafePush.stdout).toContain(`drop index ${schemaName}.users.users_email_idx`)
    expect(secondSafePush.stdout).toContain(`manual column migration required for ${schemaName}.users.email`)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli migrate generate can split safe and destructive changes", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await writeFile(
      schemaFile(workspace),
      renderTableSource(schemaName, `  id: C.text(),\n  nickname: C.text().pipe(C.nullable)`)
    )

    const safeGenerate = await runCli("migrate", "generate", "--config", config, "--name", "safe_phase")
    expect(safeGenerate.exitCode, safeGenerate.stdout + safeGenerate.stderr).toBe(0)
    expect(safeGenerate.stderr).toContain("wrote 0001_safe_phase.sql")
    expect(safeGenerate.stderr).toContain(`drop column ${schemaName}.users.email`)
    expect(safeGenerate.stderr).toContain("skipped changes:")

    const safeSql = await readFile(join(workspace, "migrations", "0001_safe_phase.sql"), "utf8")
    expect(safeSql).toContain(`alter table "${schemaName}"."users" add column "nickname" text;`)
    expect(safeSql).not.toContain(`drop column "email"`)

    const safeUp = await runCli("migrate", "up", "--config", config)
    expect(safeUp.exitCode, safeUp.stdout + safeUp.stderr).toBe(0)
    expect(safeUp.stderr).toContain("applied 1 migration(s)")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "nickname" }
    ])

    const destructiveGenerate = await runCli(
      "migrate",
      "generate",
      "--config",
      config,
      "--allow-destructive",
      "--name",
      "destructive_phase"
    )
    expect(destructiveGenerate.exitCode, destructiveGenerate.stdout + destructiveGenerate.stderr).toBe(0)
    expect(destructiveGenerate.stderr).toContain("wrote 0002_destructive_phase.sql")

    const destructiveSql = await readFile(join(workspace, "migrations", "0002_destructive_phase.sql"), "utf8")
    expect(destructiveSql).toContain(`alter table "${schemaName}"."users" drop column "email";`)
    expect(destructiveSql).not.toContain(`add column "nickname"`)

    const destructiveUp = await runCli("migrate", "up", "--config", config)
    expect(destructiveUp.exitCode, destructiveUp.stdout + destructiveUp.stderr).toBe(0)
    expect(destructiveUp.stderr).toContain("applied 1 migration(s)")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "nickname" }
    ])

    const finalPushDryRun = await runCli("push", "--config", config, "--dry-run")
    expect(finalPushDryRun.exitCode, finalPushDryRun.stdout + finalPushDryRun.stderr).toBe(0)
    expect(finalPushDryRun.stdout).toContain("planned changes: none")
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli applies pending migrations from alternate dirs and tables in order", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    await writeFile(join(workspace, "effectdb.config.ts"), renderSchemaSource(schemaName, {
      databaseUrl: postgresUrl,
      migrationsDir: "db/migrations",
      migrationsTable: `${schemaName}.migration_log`
    }))

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await mkdir(join(workspace, "db", "migrations"), { recursive: true })
    await Bun.write(join(workspace, "db", "migrations", "9999_add_nickname.sql"), `alter table "${schemaName}"."users" add column "nickname" text;\n`)
    await Bun.write(join(workspace, "db", "migrations", "10000_add_title.sql"), `alter table "${schemaName}"."users" add column "title" text;\n`)
    await Bun.write(join(workspace, "db", "migrations", "9998_add_slug.sql"), `alter table "${schemaName}"."users" add column "slug" text;\n`)

    const migrateUp = await runCli("migrate", "up", "--config", config)
    expect(migrateUp.exitCode, migrateUp.stdout + migrateUp.stderr).toBe(0)
    expect(migrateUp.stderr).toContain("applied 3 migration(s)")
    expect(migrateUp.stderr).toContain("9998_add_slug.sql")
    expect(migrateUp.stderr).toContain("9999_add_nickname.sql")
    expect(migrateUp.stderr).toContain("10000_add_title.sql")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "slug" },
      { column_name: "nickname" },
      { column_name: "title" }
    ])

    const recordedMigrations = await execPostgres(`
      select name
      from "${schemaName}"."migration_log"
      order by id
    `)
    expect(recordedMigrations).toEqual([
      { name: "9998_add_slug.sql" },
      { name: "9999_add_nickname.sql" },
      { name: "10000_add_title.sql" }
    ])

    const secondUp = await runCli("migrate", "up", "--config", config)
    expect(secondUp.exitCode, secondUp.stdout + secondUp.stderr).toBe(0)
    expect(secondUp.stderr).toContain("no pending migrations")
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli reports migration status, rolls back, and repairs orphaned records", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await mkdir(join(workspace, "migrations"), { recursive: true })
    await Bun.write(join(workspace, "migrations", "0001_add_slug.sql"), `
-- effect-db:up
alter table "${schemaName}"."users" add column "slug" text;
-- effect-db:down
alter table "${schemaName}"."users" drop column "slug";
`)
    await Bun.write(join(workspace, "migrations", "0002_add_nickname.sql"), `
-- effect-db:up
alter table "${schemaName}"."users" add column "nickname" text;
-- effect-db:down
alter table "${schemaName}"."users" drop column "nickname";
`)

    const statusBefore = await runCli("migrate", "status", "--config", config)
    expect(statusBefore.exitCode, statusBefore.stdout + statusBefore.stderr).toBe(0)
    expect(statusBefore.stdout).toContain("applied migrations (0):")
    expect(statusBefore.stdout).toContain("pending migrations (2):")

    const migrateUp = await runCli("migrate", "up", "--config", config)
    expect(migrateUp.exitCode, migrateUp.stdout + migrateUp.stderr).toBe(0)
    expect(migrateUp.stderr).toContain("applied 2 migration(s)")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "slug" },
      { column_name: "nickname" }
    ])

    const statusAfterUp = await runCli("migrate", "status", "--config", config)
    expect(statusAfterUp.exitCode, statusAfterUp.stdout + statusAfterUp.stderr).toBe(0)
    expect(statusAfterUp.stdout).toContain("applied migrations (2):")
    expect(statusAfterUp.stdout).toContain("pending migrations (0):")

    const migrateDown = await runCli("migrate", "down", "--config", config, "--steps", "1")
    expect(migrateDown.exitCode, migrateDown.stdout + migrateDown.stderr).toBe(0)
    expect(migrateDown.stderr).toContain("rolled back 1 migration(s)")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "slug" }
    ])

    await execPostgres(`
      insert into "${schemaName}"."effect_qb_migrations" (name)
      values ('9999_orphan.sql');
    `)

    const repair = await runCli("migrate", "repair", "--config", config)
    expect(repair.exitCode, repair.stdout + repair.stderr).toBe(0)
    expect(repair.stderr).toContain("repaired 1 migration record(s)")

    const statusAfterRepair = await runCli("migrate", "status", "--config", config)
    expect(statusAfterRepair.exitCode, statusAfterRepair.stdout + statusAfterRepair.stderr).toBe(0)
    expect(statusAfterRepair.stdout).toContain("applied migrations (1):")
    expect(statusAfterRepair.stdout).toContain("pending migrations (1):")
    expect(statusAfterRepair.stdout).not.toContain("9999_orphan.sql")
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli records and verifies migration checksums", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await mkdir(join(workspace, "migrations"), { recursive: true })
    const migrationPath = join(workspace, "migrations", "0001_add_slug.sql")
    await Bun.write(
      migrationPath,
      `alter table "${schemaName}"."users" add column "slug" text;\n`
    )

    const migrateUp = await runCli("migrate", "up", "--config", config)
    expect(migrateUp.exitCode, migrateUp.stdout + migrateUp.stderr).toBe(0)

    const ledgerRows = await execPostgres<{
      readonly name: string
      readonly checksum: string | null
    }>(`
      select name, checksum
      from "${schemaName}"."effect_qb_migrations"
      order by id
    `)
    expect(ledgerRows).toEqual([{ name: "0001_add_slug.sql", checksum: ledgerRows[0]?.checksum ?? null }])
    expect(ledgerRows[0]?.checksum).toMatch(/^sha256:/)

    await Bun.write(
      migrationPath,
      `alter table "${schemaName}"."users" add column "slug" varchar(64);\n`
    )

    const status = await runCli("migrate", "status", "--config", config)
    expect(status.exitCode, status.stdout + status.stderr).not.toBe(0)
    expect(`${status.stdout}\n${status.stderr}`).toContain("Migration checksum mismatch for '0001_add_slug.sql'")
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli selects each rollback under the migration lock", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  let runningRollbacks: Promise<readonly Awaited<ReturnType<typeof runCliUnlocked>>[]> | undefined
  try {
    const config = configFile(workspace)
    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)
    const directory = join(workspace, "migrations")
    const ledger = `${schemaName}.effect_qb_migrations`
    await mkdir(directory, { recursive: true })
    for (const [index, column] of ["slug", "comment"].entries()) {
      await Bun.write(join(directory, `000${index + 1}_add_${column}.sql`), `-- effect-db:up
alter table "${schemaName}".users add column "${column}" text;
-- effect-db:down
alter table "${schemaName}".users drop column "${column}";
`)
    }
    const up = await runCli("migrate", "up", "--config", config)
    expect(up.exitCode, up.stdout + up.stderr).toBe(0)

    const results = await runPostgres(Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const { rollbacks } = yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql.unsafe("select pg_advisory_xact_lock(hashtext($1), 0)", [ledger])
        const rollbacks = Promise.all([
          runCliUnlocked("migrate", "down", "--config", config),
          runCliUnlocked("migrate", "down", "--config", config)
        ])
        runningRollbacks = rollbacks
        // Queue both commands before releasing the lock so both contend for the same ledger.
        yield* Effect.gen(function*() {
          while (true) {
            const [waiting] = yield* sql.unsafe<{ count: number }>(`
              select count(*)::int as count from pg_locks
              where locktype = 'advisory' and classid = hashtext($1)::oid
                and objid = 0 and objsubid = 2 and not granted
            `, [ledger])
            if (waiting?.count === 2) return
            yield* Effect.sleep("50 millis")
          }
        }).pipe(Effect.timeout("15 seconds"))
        return { rollbacks }
      }))
      return yield* Effect.promise(() => rollbacks)
    }))

    for (const result of results) expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(await execPostgres(`select name from "${schemaName}".effect_qb_migrations`)).toEqual([])
    expect(await listColumns(schemaName, "users")).toEqual([{ column_name: "id" }, { column_name: "email" }])
  } finally {
    await runningRollbacks?.catch(() => undefined)
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli serializes concurrent migrate up runners", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await mkdir(join(workspace, "migrations"), { recursive: true })
    await Bun.write(join(workspace, "migrations", "0001_add_slug.sql"), `
select pg_sleep(1);
alter table "${schemaName}"."users" add column "slug" text;
`)

    const [first, second] = await Promise.all([
      runCliUnlocked("migrate", "up", "--config", config),
      runCliUnlocked("migrate", "up", "--config", config)
    ])

    expect(first.exitCode, first.stdout + first.stderr).toBe(0)
    expect(second.exitCode, second.stdout + second.stderr).toBe(0)
    expect(`${first.stdout}\n${first.stderr}\n${second.stdout}\n${second.stderr}`).toContain("applied 1 migration(s)")
    expect(`${first.stdout}\n${first.stderr}\n${second.stdout}\n${second.stderr}`).toContain("no pending migrations")

    const ledgerRows = await execPostgres<{
      readonly count: number
    }>(`
      select count(*)::int as count
      from "${schemaName}"."effect_qb_migrations"
    `)
    expect(ledgerRows).toEqual([{ count: 1 }])

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "slug" }
    ])
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli surfaces manual enum changes during push and migrate generate", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import * as Schema from "effect/Schema"
import * as Pg from "effect-qb/postgres"
import { Query as Q, Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")
const types = Pg.Schema.make("__SCHEMA__")

const status = types.enum("status", ["pending", "active"])

export const users = db.table("users", {
  id: C.text(),
  status: C.custom(Schema.String, Pg.Type.enum("status")).pipe(Pg.Column.ddlType("\\"__SCHEMA__\\".\\"status\\""))
}).pipe(
  Table.primaryKey((table) => table.id)
)

export { status }
`)
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await writeFile(schemaFile(workspace), `
import * as Schema from "effect/Schema"
import * as Pg from "effect-qb/postgres"
import { Query as Q, Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make(${JSON.stringify(schemaName)})
const types = Pg.Schema.make(${JSON.stringify(schemaName)})

const status = types.enum("status", ["pending"])

export const users = db.table("users", {
  id: C.text(),
  status: C.custom(Schema.String, Pg.Type.enum("status")).pipe(Pg.Column.ddlType(${JSON.stringify(`"${schemaName}"."status"`)}))
}).pipe(
  Table.primaryKey((table) => table.id)
)

export { status }
`)

    const shrinkPush = await runCli("push", "--config", config)
    expect(shrinkPush.exitCode, shrinkPush.stdout + shrinkPush.stderr).toBe(0)
    expect(shrinkPush.stdout).toContain(`manual enum migration required for ${schemaName}.status`)
    expect(shrinkPush.stderr).toContain("no executable statements selected")
    expect(shrinkPush.stderr).toContain("skipped changes:")

    const shrinkGenerate = await runCli("migrate", "generate", "--config", config, "--name", "enum_shrink")
    expect(shrinkGenerate.exitCode, shrinkGenerate.stdout + shrinkGenerate.stderr).toBe(0)
    expect(shrinkGenerate.stderr).toContain("no executable migration changes selected")
    expect(shrinkGenerate.stderr).toContain(`manual enum migration required for ${schemaName}.status`)

    await writeFile(schemaFile(workspace), `
import * as Schema from "effect/Schema"
import * as Pg from "effect-qb/postgres"
import { Query as Q, Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make(${JSON.stringify(schemaName)})
const types = Pg.Schema.make(${JSON.stringify(schemaName)})

const status = types.enum("status", ["active", "pending"])

export const users = db.table("users", {
  id: C.text(),
  status: C.custom(Schema.String, Pg.Type.enum("status")).pipe(Pg.Column.ddlType(${JSON.stringify(`"${schemaName}"."status"`)}))
}).pipe(
  Table.primaryKey((table) => table.id)
)

export { status }
`)

    const reorderPush = await runCli("push", "--config", config)
    expect(reorderPush.exitCode, reorderPush.stdout + reorderPush.stderr).toBe(0)
    expect(reorderPush.stdout).toContain(`manual enum migration required for ${schemaName}.status`)
    expect(reorderPush.stderr).toContain("no executable statements selected")

    const reorderGenerate = await runCli("migrate", "generate", "--config", config, "--name", "enum_reorder")
    expect(reorderGenerate.exitCode, reorderGenerate.stdout + reorderGenerate.stderr).toBe(0)
    expect(reorderGenerate.stderr).toContain("no executable migration changes selected")
    expect(reorderGenerate.stderr).toContain(`manual enum migration required for ${schemaName}.status`)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pull creates source definitions for unmanaged tables", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)
    const initialSchema = await readSchema(workspace)

    const initialPush = await runCli("push", "--config", config)
    expect(initialPush.exitCode, initialPush.stdout + initialPush.stderr).toBe(0)

    await execPostgres(`
      create table "${schemaName}"."profiles" (
        "id" text not null primary key
      );
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stdout).toContain("update schema.ts")
    const nextSchema = await readSchema(workspace)
    expect(nextSchema).not.toBe(initialSchema)
    expect(nextSchema).toContain(`const profiles = db.table("profiles"`)
    expect(nextSchema).toContain(`export { users, profiles }`)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pull fails when filtered tables reference missing source targets", async () => {
  const { workspace, schemaName } = await makeWorkspaceWithFiles({
    "schema.ts": `
import * as Pg from "effect-qb/postgres"
import { Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

export const users = db.table("users", {
  id: C.uuid(),
  email: C.text()
}).pipe(
  Table.primaryKey((table) => table.id)
)
`
  }, {
    databaseUrl: postgresUrl,
    filter: {
      tables: ["users"]
    }
  })
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      create table "${schemaName}"."orgs" (
        "id" uuid not null primary key
      );

      alter table "${schemaName}"."users"
      add column "orgId" uuid,
      add constraint "users_org_id_fkey"
      foreign key ("orgId") references "${schemaName}"."orgs" ("id");
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).not.toBe(0)
    expect(`${pull.stdout}\n${pull.stderr}`).toContain(`Cannot render foreign key from ${schemaName}.users to missing source table '${schemaName}.orgs'`)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli accepts --url overrides over the configured database url", async () => {
  const { workspace, schemaName } = await makeWorkspace(
    undefined,
    "postgres://effect_qb:effect_qb@127.0.0.1:1/effect_qb_test"
  )
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const failedPush = await runCli("push", "--config", config)
    expect(failedPush.exitCode, failedPush.stdout + failedPush.stderr).not.toBe(0)
    expect(`${failedPush.stdout}\n${failedPush.stderr}`).toContain("Failed to connect")

    const push = await runCli("push", "--config", config, "--url", postgresUrl)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)
    expect(push.stderr).toContain("applied 2 statement(s)")

    const createdTables = await execPostgres(
      `select tablename from pg_tables where schemaname = $1 order by tablename`,
      [schemaName]
    )
    expect(createdTables).toEqual([{ tablename: "users" }])

    await execPostgres(`
      alter table "${schemaName}"."users" add column "name" text;
    `)

    const pull = await runCli("pull", "--config", config, "--url", postgresUrl)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stderr).toContain("updated 1 file(s)")

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`name: Column.text().pipe(Column.nullable)`)

    await writeFile(
      schemaFile(workspace),
      pulledSchema.replace(
        `  name: Column.text().pipe(Column.nullable)\n`,
        `  name: Column.text().pipe(Column.nullable),\n  nickname: Column.text().pipe(Column.nullable)\n`
      )
    )

    const migrateGenerate = await runCli("migrate", "generate", "--config", config, "--url", postgresUrl, "--name", "override_path")
    expect(migrateGenerate.exitCode, migrateGenerate.stdout + migrateGenerate.stderr).toBe(0)
    expect(migrateGenerate.stderr).toContain("wrote 0001_override_path.sql")

    const migrateUp = await runCli("migrate", "up", "--config", config, "--url", postgresUrl)
    expect(migrateUp.exitCode, migrateUp.stdout + migrateUp.stderr).toBe(0)
    expect(migrateUp.stderr).toContain("applied 1 migration(s)")

    expect(await listColumns(schemaName, "users")).toEqual([
      { column_name: "id" },
      { column_name: "email" },
      { column_name: "name" },
      { column_name: "nickname" }
    ])
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli honors source include exclude and table filters across multiple files", async () => {
  const { workspace, schemaName } = await makeWorkspaceWithFiles({
    "tables/users.ts": `
import * as Pg from "effect-qb/postgres"
import { Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

export const users = db.table("users", {
  id: C.text(),
  email: C.text()
}).pipe(
  Table.primaryKey((table) => table.id)
)
`,
    "tables/orgs.ts": `
import * as Pg from "effect-qb/postgres"
import { Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

export const orgs = db.table("orgs", {
  id: C.text(),
  name: C.text()
}).pipe(
  Table.primaryKey((table) => table.id)
)
`,
    "tables/ignored.ts": `
import * as Pg from "effect-qb/postgres"
import { Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

export const audits = db.table("audits", {
  id: C.text()
}).pipe(
  Table.primaryKey((table) => table.id)
)
`
  }, {
    databaseUrl: postgresUrl,
    include: ["tables/**/*.ts"],
    exclude: ["tables/ignored.ts"],
    filter: {
      tables: ["users", "orgs"]
    }
  })
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)
    const ignoredBefore = await readFile(join(workspace, "tables", "ignored.ts"), "utf8")

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    const createdTables = await execPostgres(
      `select tablename from pg_tables where schemaname = $1 order by tablename`,
      [schemaName]
    )
    expect(createdTables).toEqual([
      { tablename: "orgs" },
      { tablename: "users" }
    ])

    await execPostgres(`
      create table "${schemaName}"."audits" (
        "id" text not null primary key
      );

      alter table "${schemaName}"."users" add column "nickname" text;
      alter table "${schemaName}"."orgs" add column "slug" text;
    `)

    const pullDryRun = await runCli("pull", "--config", config, "--dry-run")
    expect(pullDryRun.exitCode, pullDryRun.stdout + pullDryRun.stderr).toBe(0)
    expect(pullDryRun.stdout).toContain("update tables/orgs.ts")
    expect(pullDryRun.stdout).toContain("update tables/users.ts")
    expect(pullDryRun.stdout).not.toContain("ignored.ts")

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stderr).toContain("updated 2 file(s)")

    expect(await readFile(join(workspace, "tables", "users.ts"), "utf8")).toContain("nickname")
    expect(await readFile(join(workspace, "tables", "orgs.ts"), "utf8")).toContain("slug")
    expect(await readFile(join(workspace, "tables", "ignored.ts"), "utf8")).toBe(ignoredBefore)

    const secondPullDryRun = await runCli("pull", "--config", config, "--dry-run")
    expect(secondPullDryRun.exitCode, secondPullDryRun.stdout + secondPullDryRun.stderr).toBe(0)
    expect(secondPullDryRun.stderr).toContain("schema definitions are already up to date")
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli ignores implicit text casts on varchar inputs after push", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import { Check, Column, Index, Query, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const label = Query.column("label", Type.text())
const category = Query.column("category", Type.text())
const lower = Pg.Function.lower(label)
export const items = Pg.Schema.make("__SCHEMA__").table("items", {
  label: Column.varchar(40),
  category: Column.text(),
  folded: Column.text().pipe(Column.generated(lower))
}).pipe(
  Check.make("label_check", Query.isNotNull(Pg.Function.upper(label))),
  Check.make("label_allowed", Query.neq(Pg.Function.lower(label), "blocked")),
  Check.make("category_allowed", Query.neq(Pg.Function.upper(category), "HIDDEN")),
  Index.make(t => t.label).pipe(
    Index.named("label_idx"),
    Pg.Index.keys(() => [{ expression: lower }]),
    Pg.Index.where(Query.eq(lower, "active"))
  )
)
`)
  try {
    const args = ["--config", configFile(workspace), "--format", "json"] as const
    const push = await runCli("push", ...args)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)
    const check = await runCli("check", ...args)
    expect(check.exitCode, check.stdout + check.stderr).toBe(0)
    expect(JSON.parse(check.stdout)).toMatchObject({ drift: false, changes: [] })
    const dry = await runCli("push", "--dry-run", ...args)
    expect(dry.exitCode, dry.stdout + dry.stderr).toBe(0)
    expect(JSON.parse(dry.stdout).changes).toEqual([])

    const source = await readSchema(workspace)
    await writeFile(schemaFile(workspace), source.replace("generated(lower)", "generated(Pg.Function.upper(label))"))
    const changed = await runCli("check", ...args)
    expect(changed.exitCode, changed.stdout + changed.stderr).toBe(2)
    expect(JSON.parse(changed.stdout)).toMatchObject({
      drift: true, changes: [{ kind: "manual", member: "folded" }]
    })

    await writeFile(schemaFile(workspace), source)
    await execPostgres(`alter table "${schemaName}".items rename to inventory`)
    const pull = await runCli("pull", "--config", configFile(workspace))
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    const pulled = await import(schemaFile(workspace))
    expect(Object.keys(pulled)).toEqual(["items"])
    expect(Pg.Metadata.toTableModel(pulled.items).name).toBe("inventory")
    const after = await runCli("check", ...args)
    expect(after.exitCode, after.stdout + after.stderr).toBe(0)

    await execPostgres(`
      create index precise_idx on "${schemaName}".inventory ((scale(1.00) + length(label)))
      where char_length(label) > scale(1.0)
    `)
    const pulledIndex = await runCli("pull", "--config", configFile(workspace))
    expect(pulledIndex.exitCode, pulledIndex.stdout + pulledIndex.stderr).toBe(0)
    const withIndex = await readSchema(workspace)
    expect(withIndex).toContain("scale(1.00)")
    expect(withIndex).toContain("scale(1.0)")
    await assertIdempotentPullPush(configFile(workspace))
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli round-trips enum, foreign-key, generated, identity, and rich index metadata", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import * as Schema from "effect/Schema"
import * as Pg from "effect-qb/postgres"
import { Cast, ForeignKey, Index, PrimaryKey, Query as Q, Table, Type, Unique } from "effect-qb"
import { Column as C } from "effect-qb"

const tables = Pg.Schema.make("__SCHEMA__")
const types = Pg.Schema.make("__SCHEMA__")

const status = types.enum("status", ["pending", "active"])

const orgs = tables.table("orgs", {
  id: C.uuid(),
  slug: C.text()
}).pipe(
  PrimaryKey.make((table) => table.id).pipe(PrimaryKey.named("orgs_pkey")),
  Unique.make((table) => table.slug).pipe(Unique.named("orgs_slug_key"))
)

const users = tables.table("users", {
  id: C.int().pipe(Pg.Column.identityByDefault),
  orgId: C.uuid(),
  status: C.custom(Schema.String, Pg.Type.enum("status")).pipe(Pg.Column.ddlType("\\"__SCHEMA__\\".\\"status\\"")),
  email: C.text(),
  alias: C.text().pipe(C.nullable),
  displayName: C.text().pipe(C.default(Cast.to(Q.literal("guest"), Type.text()))),
  emailLower: C.text().pipe(C.generated(Pg.Function.lower(Q.column("email", Type.text())))),
  note: C.text().pipe(C.nullable)
}).pipe(
  PrimaryKey.make((table) => table.id).pipe(PrimaryKey.named("users_pkey")),
  Unique.make((table) => table.alias).pipe(Unique.named("users_alias_key"), Pg.Unique.nullsNotDistinct),
  ForeignKey.make((table) => table.orgId, () => orgs.id).pipe(
    ForeignKey.named("users_org_id_fkey"),
    ForeignKey.onDelete("cascade"),
    ForeignKey.onUpdate("noAction"),
    Pg.ForeignKey.deferrable,
    Pg.ForeignKey.initiallyDeferred
  ),
  Index.make((table) => table.email).pipe(
    Index.named("users_email_lookup_idx"),
    Pg.Index.using("btree"),
    Pg.Index.keys(() => [{
      expression: Pg.Function.lower(Q.column("email", Type.text())),
      order: "desc",
      nulls: "last"
    }]),
    Pg.Index.include((table) => table.displayName),
    Pg.Index.where(Q.isNotNull(Q.column("email", Type.text())))
  ),
  Index.make((table) => table.note).pipe(
    Index.named("users_note_idx"),
    Pg.Index.key((table) => table.note, { order: "asc", nulls: "first" }),
    Pg.Index.where(Q.isNotNull(Q.column("note", Type.text())))
  )
  )

export { status, orgs, users }
`)
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)
    expect(push.stdout).toContain(`create enum ${schemaName}.status`)
    expect(push.stdout).toContain(`create table ${schemaName}.users`)

    const databaseObjects = await execPostgres(
      `select tablename from pg_tables where schemaname = $1 order by tablename`,
      [schemaName]
    )
    expect(databaseObjects).toEqual([
      { tablename: "orgs" },
      { tablename: "users" }
    ])

    const indexes = await execPostgres(
      `select indexname from pg_indexes where schemaname = $1 and tablename = 'users' order by indexname`,
      [schemaName]
    )
    expect(indexes).toEqual([
      { indexname: "users_alias_key" },
      { indexname: "users_email_lookup_idx" },
      { indexname: "users_note_idx" },
      { indexname: "users_pkey" }
    ])

    const pullDryRun = await runCli("pull", "--config", config, "--dry-run")
    expect(pullDryRun.exitCode, pullDryRun.stdout + pullDryRun.stderr).toBe(0)
    expect(pullDryRun.stdout).toContain("update schema.ts")

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stderr).toContain("updated 1 file(s)")

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`const status = types.enum("status", ["pending", "active"])`)
    expect(pulledSchema).toContain(`Column.identityByDefault`)
    expect(pulledSchema).toContain(`status: status.column()`)
    expect(pulledSchema).toContain(`users_org_id_fkey`)
    expect(pulledSchema).toContain(`users_alias_key`)
    expect(pulledSchema).toContain(`nullsNotDistinct: true`)
    expect(pulledSchema).toContain(`onDelete: "cascade"`)
    expect(pulledSchema).toContain(`deferrable: true`)
    expect(pulledSchema).toContain(`initiallyDeferred: true`)
    expect(pulledSchema).toContain(`users_email_lookup_idx`)
    expect(pulledSchema).toContain(`Pg.Index.include((table) => table.displayName)`)
    expect(pulledSchema).toContain(`order: "desc"`)
    expect(pulledSchema).toContain(`nulls: "last"`)
    expect(pulledSchema).toContain(`users_note_idx`)
    expect(pulledSchema).toContain(`nulls: "first"`)
    expect(pulledSchema).toContain(`emailLower`)
    expect(pulledSchema).toContain(`Column.generated(`)

    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pulls supported checks and deferrable constraints into canonical source definitions", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import * as Pg from "effect-qb/postgres"
import { PrimaryKey, Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

export const users = db.table("users", {
  id: C.int(),
  email: C.text()
})
`)
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."users"
      add constraint "users_pkey" primary key ("id") deferrable initially deferred,
      add constraint "users_email_key" unique ("email") deferrable initially deferred,
      add constraint "users_email_check" check ("email" <> 'blocked') no inherit;
    `)

    const pullDryRun = await runCli("pull", "--config", config, "--dry-run")
    expect(pullDryRun.exitCode, pullDryRun.stdout + pullDryRun.stderr).toBe(0)
    expect(pullDryRun.stdout).toContain("update schema.ts")

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stderr).toContain("updated 1 file(s)")

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`users_pkey`)
    expect(pulledSchema).toContain(`deferrable: true`)
    expect(pulledSchema).toContain(`initiallyDeferred: true`)
    expect(pulledSchema).toContain(`users_email_key`)
    expect(pulledSchema).toContain(`users_email_check`)
    expect(pulledSchema).toContain(`Pg.Check.noInherit`)

  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli canonicalizes pulled enums, schemas, and sequences in new files", async () => {
  const { workspace, schemaName } = await makeEmptyWorkspace({
    filter: {
      schemas: undefined,
      tables: ["users"]
    }
  })
  try {
    await dropSchema(schemaName)
    const sequenceRegclass = `'${schemaName}.users_id_seq'::regclass`
    await execPostgres(`
      create schema "${schemaName}";
      create type "${schemaName}"."status" as enum ('pending', 'active');
      create sequence "${schemaName}"."users_id_seq";
      create table "${schemaName}"."users" (
        "id" bigint not null default nextval(${sequenceRegclass}),
        "status" "${schemaName}"."status" not null default 'active'::"${schemaName}"."status",
        constraint "users_pkey" primary key ("id")
      );
    `)

    const pull = await runCli("pull", "--config", configFile(workspace))
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stdout).toContain(`create src/${schemaName}.schema.ts`)

    const pulled = await readFile(join(workspace, "src", `${schemaName}.schema.ts`), "utf8")
    expect(pulled).toContain(`const ${schemaName} = Pg.Schema.make("${schemaName}")`)
    expect(pulled).toContain(`const status = ${schemaName}.enum("status", ["pending", "active"])`)
    expect(pulled).toContain(`status: status.column().pipe(`)
    expect(pulled).toContain(`Column.default(StdRoot.Query.literal("active").pipe(Cast.to(status.type())))`)
    expect(pulled).toContain(`Column.default(Pg.Function.nextVal(${schemaName}.sequence("users_id_seq")))`)
    expect(pulled).not.toContain(`Column.ddlType("${schemaName}.status")`)
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await dropSchema(schemaName)
  }
})

test("pull round-trips named primary keys on tables with nullable columns", async () => {
  const { workspace, schemaName } = await makeEmptyWorkspace()
  const config = configFile(workspace)
  const file = join(workspace, "src", `${schemaName}.schema.ts`)
  try {
    await execPostgres(`
      create schema "${schemaName}";
      create table "${schemaName}".people (
        id integer, bio text, constraint "People Key" primary key (id)
      );
      create table "${schemaName}".translations (
        locale text, org integer, note text,
        constraint translations_pk primary key (org, locale) deferrable initially deferred,
        constraint translations_note_key unique (org, note)
      );
      create table "${schemaName}".tags (
        tag text, description text, constraint tags_pk primary key (tag) deferrable
      );
    `)
    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    const pulled = await readFile(file, "utf8")
    expect(pulled).toContain('PrimaryKey.named("People Key")')
    expect(pulled).toContain('PrimaryKey.make((table) => [table.org, table.locale], PrimaryKey.named("translations_pk")')
    expect(pulled).toContain('Unique.named("translations_note_key")')
    expect(pulled).toContain('PrimaryKey.named("tags_pk")')
    expect(pulled).toContain("Pg.PrimaryKey.initiallyDeferred")
    expect(pulled).toContain("Pg.PrimaryKey.deferrable")
    await Bun.$`bunx --no-install tsrs --ignoreConfig --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --module NodeNext ${file}`
    await assertIdempotentPullPush(config)
    expect(await readFile(file, "utf8")).toBe(pulled)
  } finally {
    await dropSchema(schemaName)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("pull preserves occupied import aliases across additions and repeated pulls", async () => {
  const { workspace, schemaName } = await makeEmptyWorkspace()
  const config = configFile(workspace)
  const file = join(workspace, "src", `${schemaName}.schema.ts`)
  const original = `import * as Pg from "effect-qb/postgres/trigram"
import type * as Schema from "effect/Schema"
import { Query as Column } from "effect-qb"
export const search = Pg.similarity
export const marker = Column.literal("Pg.Schema.make")
export const Pg_2 = "reserved"
export type Table = "application table"
export const PrimaryKey = "application id"
export const ForeignKey = "application key"`
  try {
    await writeFile(file, original + "\n")
    await execPostgres(`
      create schema "${schemaName}";
      create table "${schemaName}".people (
        id integer primary key, parent integer references "${schemaName}".people(id), profile jsonb
      );
    `)
    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    const pulled = await readFile(file, "utf8")
    expect(pulled).toContain(original)
    expect(pulled).toContain('import * as Pg_3 from "effect-qb/postgres"')
    expect(pulled).toContain('import * as Schema_2 from "effect/Schema"')
    expect(pulled).toContain("Column as Column_2")
    expect(pulled).toContain('Table_2.make("people"')
    expect(pulled).toContain('PrimaryKey_2.make((table) => table.id, PrimaryKey_2.named("people_pkey"))')
    expect(pulled).toContain("ForeignKey as ForeignKey_2")
    expect(pulled).toContain("Pg_3.Column.jsonb(Schema_2.Unknown)")
    expect(pulled).toContain("Column_2.int()")
    expect(pulled).toContain("ForeignKey_2.make(")
    await Bun.$`bunx --no-install tsrs --ignoreConfig --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --module NodeNext ${file}`
    await assertIdempotentPullPush(config)
    expect(await readFile(file, "utf8")).toBe(pulled)
    await execPostgres(`alter table "${schemaName}".people drop constraint people_parent_fkey`)
    const removed = await runCli("pull", "--config", config)
    expect(removed.exitCode, removed.stdout + removed.stderr).toBe(0)
    const withoutKey = await readFile(file, "utf8")
    expect(withoutKey).toContain(original)
    expect(withoutKey).not.toContain("ForeignKey_2.make(")
    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

const assertExtensionPull = async (schema: string) => {
  const ext = `"${schema.replaceAll('"', '""')}"`
  // PostGIS's installer disallows embedded double quotes, so rename after installation.
  const initial = schema.includes('"') ? `tools_${randomId()}` : ext
  const fixtures = [
    ["vector", `embedding ${ext}.vector(3) not null, vectors ${ext}.vector(4)[] not null, flexible ${ext}.vector default '[1,2,3]', grid ${ext}.vector(2)[][]`,
      ["column(3)", "column(4)", "column()", "Pg.Column.array({ nullableElements: true })", "vector_cosine_ops"]],
    ["full-text", `title text, terms tsvector generated always as (to_tsvector('english', title)) stored, query tsquery`,
      ["vectorColumn()", "queryColumn()", "Column.generated("]],
    ["postgis", `place ${ext}.geography(Point,4326), outline ${ext}.geometry(Polygon,3857)[]`,
      ["geography.column()", "geometry.column()", "Point,4326", "Polygon,3857"]],
    ["ltree", `path ${ext}.ltree, pattern ${ext}.lquery`, ["column()", "patternType().column()"]],
    ["hstore", `labels ${ext}.hstore[], tags ${ext}.hstore`, ["column()", "Pg.Column.array({ nullableElements: true })"]],
    ["citext", `email ${ext}.citext not null`, ["column()"]]
  ] as const
  const names = fixtures.map(([module]) => `app_${module.replace("-", "_")}_${randomId()}`)
  const mixed = `mixed_${randomId()}`
  const plain = `plain_${randomId()}`
  const schemas = [...names, mixed, plain]
  const { workspace } = await makeEmptyWorkspace({ filter: { schemas } })
  const config = configFile(workspace)
  const read = (name: string) => readFile(join(workspace, "src", `${name}.schema.ts`), "utf8")
  let created: string | undefined
  try {
    await execPostgres(`create schema ${initial}`)
    created = initial
    await execPostgres(`
      create extension postgis with schema ${initial};
      ${initial === ext ? "" : `alter schema ${initial} rename to ${ext};`}
    `)
    created = ext
    await execPostgres(`
      ${["vector", "ltree", "hstore", "citext"].map(name => `create extension ${name} with schema ${ext};`).join("\n")}
      ${schemas.map(name => `create schema ${name};`).join("\n")}
      ${fixtures.map(([, columns], i) => `create table ${names[i]}.items (${columns});`).join("\n")}
      create index items_cosine on ${names[0]}.items using hnsw (embedding ${ext}.vector_cosine_ops);
      create index items_search on ${names[1]}.items using gin (terms);
      insert into ${names[0]}.items values ('[1,2,3]', array[null, '[4,3,2,1]']::${ext}.vector(4)[], null,
        array[[null, '[1,2]'], ['[3,4]', null]]::${ext}.vector(2)[][]);
      create domain ${mixed}.feature as ${ext}.vector(5);
      create table ${mixed}.places (id int not null, coords ${mixed}.feature, other ${ext}.vector(3), labels ${ext}.hstore);
      create type ${plain}.vector as enum ('unit', 'other');
      create table ${plain}.items (direction ${plain}.vector, label text);
    `)
    await writeFile(join(workspace, "src", "existing.ts"), `
import { Column, Table } from "effect-qb"
import * as Vec from "effect-qb/postgres/vector"
export const Hstore = "keep me"
export const places = Table.make("places", { id: Column.int() }, "${mixed}")
`)
    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    const modules = (source: string) => Array.from(source.matchAll(/from "effect-qb\/postgres\/([^"]+)"/g), m => m[1])
    for (const [i, [module, , fragments]] of fixtures.entries()) {
      const source = await read(names[i]!)
      expect(modules(source), source).toEqual([module])
      expect(source).not.toContain("Column.custom(")
      if (module !== "full-text") expect(source).toContain(`.make(${JSON.stringify(schema)})`)
      for (const fragment of fragments) expect(source, source).toContain(fragment)
    }
    expect(modules(await read(plain))).toEqual([])
    const existing = await readFile(join(workspace, "src", "existing.ts"), "utf8")
    expect(modules(existing).sort()).toEqual(["hstore", "vector"])
    expect(existing).toContain(`Vec.make(${JSON.stringify(schema)}).column(5)`)
    expect(existing).toContain(`Vec.make(${JSON.stringify(schema)}).column(3)`)
    expect(existing).toContain('export const Hstore = "keep me"')
    await writeFile(join(workspace, "consumer.ts"), `
import { type Table } from "effect-qb"
import { items } from "./src/${names[0]}.schema.js"
import { places } from "./src/existing.js"
type Row = Table.InsertOf<typeof items>
const row: Row = { embedding: [1, 2, 3], vectors: [null], grid: [[null, [1, 2]]] }
// @ts-expect-error The vector codec takes numbers, not its serialized PostgreSQL representation.
const bad: Row["embedding"] = "[1,2,3]"
// @ts-expect-error hstore accepts only string and null values.
const labels: Table.InsertOf<typeof places>["labels"] = { rating: 5 }
`)
    await writeFile(join(workspace, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true, exactOptionalPropertyTypes: true, skipLibCheck: true, noEmit: true, module: "NodeNext" },
      include: ["src/**/*.ts", "consumer.ts"]
    }))
    await Bun.$`bunx --no-install tsrs -p ${workspace}`
    await assertIdempotentPullPush(config)
    const { items } = await import(join(workspace, "src", `${names[0]}.schema.ts`))
    const distance = Vector.make(schema).l2Distance(items.embedding, [1, 2, 3])
    const all = StdRoot.Query.select({ ...items.columns, distance }).pipe(StdRoot.Query.from(items))
    expect(await runPostgres(Pg.Executor.make().execute(all))).toEqual([
      { distance: 0, embedding: [1, 2, 3], vectors: [null, [4, 3, 2, 1]], flexible: null, grid: [[null, [1, 2]], [[3, 4], null]] }
    ])
  } finally {
    await rm(workspace, { recursive: true, force: true })
    if (created) await execPostgres(`drop schema if exists ${[...schemas, created].join(", ")} cascade`)
  }
}

test("pull imports only each schema's PostgreSQL types and push sees no changes", () =>
  assertExtensionPull(`tools_${randomId()}`), 60000)

test("pull round-trips quoted extension schemas and push sees no changes", () =>
  assertExtensionPull(`My.Tools "Équipe" (${randomId()})`), 60000)

test("pull round-trips quoted extension schemas named after a keyword", () =>
  assertExtensionPull("select"), 60000)

test("pull releases the last unused extension import and preserves user references", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import { Column, Table } from "effect-qb"
import * as Path from "effect-qb/postgres/ltree"
export const path = Path.column()
export const books = Table.make("books", { id: Column.int() }, "__SCHEMA__")
`)
  const config = configFile(workspace)
  let installed = false
  try {
    await execPostgres("create extension vector with schema public")
    installed = true
    await execPostgres(`
      create schema ${schemaName};
      create table ${schemaName}.books (id int not null, embedding vector(7), history vector(7)[]);
    `)
    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(await readSchema(workspace)).toContain('Vector.make("public").column(7)')
    await assertIdempotentPullPush(config)

    await execPostgres(`alter table ${schemaName}.books drop column embedding, drop column history`)
    const update = await runCli("pull", "--config", config)
    expect(update.exitCode, update.stdout + update.stderr).toBe(0)
    const result = await readSchema(workspace)
    expect(result).not.toContain("effect-qb/postgres/vector")
    expect(result).toContain('import * as Path from "effect-qb/postgres/ltree"')
    await assertIdempotentPullPush(config)
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await dropSchema(schemaName)
    if (installed) await execPostgres("drop extension vector")
  }
}, 60000)

test("postgres cli pull preserves non-default index operator classes", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      create index "users_email_pattern_idx"
      on "${schemaName}"."users" ("email" text_pattern_ops);
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`users_email_pattern_idx`)
    expect(pulledSchema).toContain(`operatorClass: "text_pattern_ops"`)

    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pull preserves non-default index collations", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      create index "users_email_c_idx"
      on "${schemaName}"."users" (("email" collate "C"));
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`users_email_c_idx`)
    expect(pulledSchema).toContain(`collation: "C"`)

    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("pull preserves inferred constraints in mixed and composite foreign key cycles", async () => {
  const { workspace, schemaName } = await makeEmptyWorkspace()
  const config = configFile(workspace)
  const file = join(workspace, "src", `${schemaName}.schema.ts`)
  try {
    await execPostgres(`
      create schema "${schemaName}";
      create table "${schemaName}".teams (
        id integer primary key, "pipe" integer
      );
      create table "${schemaName}".members (
        team_id integer, "columns" integer, primary key (team_id, "columns"),
        foreign key (team_id) references "${schemaName}".teams (id) deferrable initially deferred
      );
      alter table "${schemaName}".teams add constraint owner_fk
        foreign key (id, "pipe") references "${schemaName}".members (team_id, "columns");
      create table "${schemaName}".nodes (
        tenant integer, id integer, parent_id integer, primary key (tenant, id),
        foreign key (tenant, parent_id) references "${schemaName}".nodes (tenant, id) deferrable
      );
    `)
    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    const pulled = await readFile(file, "utf8")
    expect(pulled).toContain("owner_fk")
    expect(pulled).toContain("table.columns.pipe")
    expect(pulled).toContain("members.columns.columns")
    expect(pulled).toContain("members_team_id_fkey")
    expect(pulled).toContain("nodes_tenant_parent_id_fkey")
    await Bun.$`bunx --no-install tsrs --ignoreConfig --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --module NodeNext ${file}`
    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pulls composite foreign keys into canonical source definitions", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import * as Pg from "effect-qb/postgres"
import { PrimaryKey, Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

const orgs = db.table("orgs", {
  tenantId: C.uuid(),
  slug: C.text(),
  name: C.text()
}).pipe(
  PrimaryKey.make((table) => [table.tenantId, table.slug]).pipe(PrimaryKey.named("orgs_pkey"))
)

const memberships = db.table("memberships", {
  tenantId: C.uuid(),
  orgSlug: C.text(),
  userId: C.uuid().pipe(C.primaryKey)
})

export { orgs, memberships }
`)
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."memberships"
      add constraint "memberships_org_fkey"
      foreign key ("tenantId", "orgSlug")
      references "${schemaName}"."orgs" ("tenantId", "slug")
      on delete cascade
      on update no action
      deferrable initially deferred;
    `)

    const pullDryRun = await runCli("pull", "--config", config, "--dry-run")
    expect(pullDryRun.exitCode, pullDryRun.stdout + pullDryRun.stderr).toBe(0)
    expect(pullDryRun.stdout).toContain("update schema.ts")

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stderr).toContain("updated 1 file(s)")

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`memberships_org_fkey`)
    expect(pulledSchema).toContain(`ForeignKey.make((table) => [table.tenantId, table.orgSlug], () => [orgs.tenantId, orgs.slug])`)
    expect(pulledSchema).toContain(`ForeignKey.onDelete("cascade")`)
    expect(pulledSchema).toContain(`ForeignKey.onUpdate("noAction")`)
    expect(pulledSchema).toContain(`Pg.ForeignKey.deferrable`)
    expect(pulledSchema).toContain(`Pg.ForeignKey.initiallyDeferred`)
    await Bun.$`bunx --no-install tsrs --ignoreConfig --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --module NodeNext ${schemaFile(workspace)}`
    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pulls schema-builder table declarations into canonical source definitions", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import * as Pg from "effect-qb/postgres"
import { Table } from "effect-qb"
import { Column as C } from "effect-qb"

const db = Pg.Schema.make("__SCHEMA__")

export const audits = db.table("audits", {
  id: C.uuid().pipe(C.primaryKey),
  actorEmail: C.text()
})
`)
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."audits"
      add column "actorName" text;

      create index "audits_actor_name_idx"
      on "${schemaName}"."audits" ("actorName");
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`const audits = db.table(`)
    expect(pulledSchema).toContain(`actorName: Column.text().pipe(Column.nullable, Pg.Column.index({ name: "audits_actor_name_idx"`)
    expect(pulledSchema).toContain(`audits_actor_name_idx`)

    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pulls builtin postgres columns with dedicated constructors", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."users"
      add column "short_name" varchar(32),
      add column "code" char(1),
      add column "labels" text[],
      add column "price" numeric(10,4),
      add column "amount" bigint,
      add column "observed_at" timestamp with time zone,
      add column "payload" jsonb;
    `)
    await execPostgres(`
      create index "users_payload_has_foo_idx"
      on "${schemaName}"."users" ("id")
      where "payload" ? 'foo';
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stderr).toContain("updated 1 file(s)")

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`payload: Pg.Column.jsonb(Schema.Unknown).pipe(Column.nullable)`)
    expect(pulledSchema).toContain(`Column.varchar(32)`)
    expect(pulledSchema).toContain(`Column.char(1)`)
    expect(pulledSchema).toContain(`Column.text().pipe(Pg.Column.array(), Column.nullable)`)
    expect(pulledSchema).toContain(`Column.number({ precision: 10, scale: 4 }).pipe(Column.nullable)`)
    expect(pulledSchema).toContain(`Column.int8()`)
    expect(pulledSchema).toContain(`Column.timestamptz()`)
    expect(pulledSchema).toContain(`Pg.Jsonb.hasKey(`)
    expect(pulledSchema).not.toContain(`Pg.Json.hasKey(`)
    expect(pulledSchema).not.toContain(`kind: "int8"`)
    expect(pulledSchema).not.toContain(`Column.ddlType("numeric(10,4)")`)
    expect(pulledSchema).not.toContain(`Column.ddlType("varchar(32)")`)
    expect(pulledSchema).not.toContain(`Column.ddlType("char(1)")`)
    expect(pulledSchema).not.toContain(`Column.ddlType("text[]")`)
    expect(pulledSchema).not.toContain(`Column.ddlType("jsonb")`)

  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pulls class table declarations into canonical source definitions", async () => {
  const { workspace, schemaName } = await makeSourceWorkspace(`
import * as Pg from "effect-qb/postgres"
import { Table } from "effect-qb"
import { Column as C } from "effect-qb"

export class Sessions extends Table.Class<Sessions>("sessions", "__SCHEMA__")({
  id: C.uuid().pipe(C.primaryKey),
  email: C.text()
}) {}
`)
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."sessions"
      add column "lastSeenAt" timestamp;

      create index "sessions_email_idx"
      on "${schemaName}"."sessions" ("email");

      alter table "${schemaName}"."sessions"
      add constraint sessions_id_email_key unique (id, email);

      create table "${schemaName}".events (
        session_id uuid, email text,
        foreign key (session_id, email) references "${schemaName}".sessions (id, email)
      );
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`class Sessions extends Table.Class<Sessions, "${schemaName}", "sessions">("sessions", "${schemaName}")({`)
    expect(pulledSchema).toContain(`lastSeenAt: Column.timestamp().pipe(`)
    expect(pulledSchema).toContain(`Column.timestamp().pipe(Column.nullable)`)
    expect(pulledSchema).toContain(`email: Column.text().pipe(Pg.Column.index({ name: "sessions_email_idx"`)
    expect(pulledSchema).toContain(`sessions_email_idx`)
    expect(pulledSchema).toContain("() => [Sessions.columns.id, Sessions.columns.email]")
    await Bun.$`bunx --no-install tsrs --ignoreConfig --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --module NodeNext ${schemaFile(workspace)}`
    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pull creates source definitions for missing enums", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      create type "${schemaName}"."status" as enum ('pending', 'active');
      alter table "${schemaName}"."users"
      add column "status" "${schemaName}"."status";
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)
    expect(pull.stdout).toContain("update schema.ts")
    const nextSchema = await readSchema(workspace)
    expect(nextSchema).toContain(`status: db.enum("status", ["pending", "active"]).column().pipe(Column.nullable)`)
    expect(nextSchema).toContain(`export { users }`)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pull renders collated check constraint expressions with the query DSL", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."users"
      add constraint "users_email_c_check"
      check ((email collate "C") <> ''::text);
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`users_email_c_check`)
    expect(pulledSchema).toContain(`StdRoot.Query.neq(StdRoot.Query.collate(StdRoot.Query.column("email", StdRoot.Type.text()), "C"), StdRoot.Query.literal("").pipe(Cast.to(StdRoot.Type.text())))`)

    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pull renders collated default expressions with the query DSL", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."users"
      add column "nickname" text default ('foo' collate "C");
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`nickname: Column.text().pipe(`)
    expect(pulledSchema).toContain(`Column.default(StdRoot.Query.collate(StdRoot.Query.literal("foo").pipe(Cast.to(StdRoot.Type.text())), "C"))`)

    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)

test("postgres cli pull renders collated generated expressions with the query DSL", async () => {
  const { workspace, schemaName } = await makeWorkspace()
  try {
    await dropSchema(schemaName)

    const config = configFile(workspace)

    const push = await runCli("push", "--config", config)
    expect(push.exitCode, push.stdout + push.stderr).toBe(0)

    await execPostgres(`
      alter table "${schemaName}"."users"
      add column "email_c" text generated always as (("email" collate "C")) stored;
    `)

    const pull = await runCli("pull", "--config", config)
    expect(pull.exitCode, pull.stdout + pull.stderr).toBe(0)

    const pulledSchema = await readSchema(workspace)
    expect(pulledSchema).toContain(`email_c: Column.text().pipe(`)
    expect(pulledSchema).toContain(`Column.generated(StdRoot.Query.collate(StdRoot.Query.column("email", StdRoot.Type.text()), "C"))`)

    await assertIdempotentPullPush(config)
  } finally {
    await dropSchema(schemaName).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true })
  }
}, 30000)
