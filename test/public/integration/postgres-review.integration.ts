import { expect, test } from "bun:test"
import { mkdtemp, readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import { synchronizeAppliedMigrationChecksums } from "../../../packages/database/src/postgres/migrate.js"
import { runPostgres } from "./helpers.ts"

const cli = join(process.cwd(), "packages/database/dist/cli.js")
const server = "postgres://effect_qb:effect_qb@127.0.0.1:55432/"
const source = `
import { Column, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
const db = Pg.Schema.make("app")
export const users = db.table("users", {
  id: Column.int(),
  name: Column.text()
}).pipe(Table.primaryKey(t => t.id))
`

const createWorkspace = async () => {
  const workspace = await mkdtemp(join(process.cwd(), "test/.tmp-review-"))
  const admin = new Bun.SQL(server + "effect_qb_test")
  const databases: string[] = []
  const close = async () => {
    try {
      for (const name of databases) await admin.unsafe(`drop database "${name}" with (force)`)
    } finally {
      await admin.close()
      await rm(workspace, { recursive: true, force: true })
    }
  }
  const createDatabase = async () => {
    const name = "effectdb_review_" + crypto.randomUUID().replaceAll("-", "")
    await admin.unsafe(`create database "${name}"`)
    databases.push(name)
    return server + name
  }
  const query = async (url: string, statement: string) => {
    const sql = new Bun.SQL(url)
    try {
      return await sql.unsafe(statement)
    } finally {
      await sql.close()
    }
  }
  const expectEmpty = async (url: string) => {
    expect(await query(url, `
      select to_regclass('public.effect_qb_migrations') as ledger, to_regnamespace('app') as schema
    `)).toEqual([{ ledger: null, schema: null }])
  }
  try {
    const live = await createDatabase()
    const disposable = await createDatabase()
    const env = { ...process.env, EFFECTDB_TEST_URL: live, EFFECTDB_DISPOSABLE_URL: "" }
    const run = async (code: number, ...args: string[]) => {
      const child = Bun.spawn(["node", cli, ...args], {
        cwd: workspace, env, stdout: "pipe", stderr: "pipe"
      })
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited
      ])
      expect(exitCode, `${args[0]} failed\n${stderr}`).toBe(code)
      return { stdout, stderr }
    }
    const json = async (code: number, ...args: string[]) =>
      JSON.parse((await run(code, ...args, "--format", "json")).stdout)

    return { workspace, live, disposable, env, run, json, query, expectEmpty, close }
  } catch (cause) {
    await close()
    throw cause
  }
}

test("effectdb reviews offline snapshots, checks live drift without writes and replays in isolation", async () => {
  const { workspace, live, disposable, env, run, json, query, expectEmpty, close } = await createWorkspace()
  try {
    await Bun.write(join(workspace, "effectdb.config.ts"), `
      export default {
        db: { url: "", urlEnv: "EFFECTDB_TEST_URL" },
        source: { include: ["schema.ts"] },
        filter: { schemas: ["app"] }
      }
    `)
    await Bun.write(join(workspace, "schema.ts"), source)
    await run(0, "migrate", "status")
    await run(0, "migrate", "down", "--dry-run")
    await run(0, "migrate", "repair", "--dry-run")
    const livePlan = await json(0, "push", "--dry-run")
    expect(livePlan).toMatchObject({
      version: 1, dialect: "postgres", dryRun: true, skipped: [],
      changes: [
        { kind: "createSchema", reversible: false },
        { kind: "createTable", reversible: true, risks: expect.any(Array) }
      ]
    })
    expect(livePlan.selected).toEqual(livePlan.changes.map(({ id }: { id: string }) => id))
    expect(await json(2, "check")).toMatchObject({ drift: true, changes: livePlan.changes })
    await run(0, "snapshot", "--out", "before.json")
    await run(1, "snapshot", "--out", "before.json")
    await expectEmpty(live)

    env.EFFECTDB_TEST_URL = ""
    await run(0, "snapshot", "--source", "--out", "after.json")
    expect(await json(0, "diff", "before.json", "after.json")).toMatchObject({
      changes: livePlan.changes, selected: livePlan.selected
    })
    await Bun.write(join(workspace, "bad.json"), "{}")
    expect((await run(1, "diff", "before.json", "bad.json")).stderr).toContain("Invalid schema snapshot")
    expect(await json(0, "migrate", "generate", "--from", "before.json", "--dry-run")).toEqual(livePlan)
    expect(await readdir(workspace)).not.toContain("migrations")
    await run(0, "migrate", "generate", "--from", "before.json", "--name", "users")
    const name = "0001_users.sql"
    const path = join(workspace, "migrations", name)
    const migration = await Bun.file(path).text()
    expect(migration).toContain("-- effect-db:down")
    expect(migration.toLowerCase()).not.toContain("drop schema")

    env.EFFECTDB_TEST_URL = live
    expect(await json(2, "check")).toMatchObject({ ledger: { pending: [name] } })
    expect((await run(1, "migrate", "verify")).stderr).toContain("EFFECTDB_DISPOSABLE_URL")
    expect((await run(1, "migrate", "verify", "--disposable-url", live)).stderr).toContain("must differ")
    env.EFFECTDB_TEST_URL = live.replace("127.0.0.1", "LOCALHOST.")
    expect((await run(1, "migrate", "verify", "--disposable-url", live.replace("127.0.0.1", "localhost"))).stderr)
      .toContain("must differ")
    env.EFFECTDB_TEST_URL = live
    env.EFFECTDB_DISPOSABLE_URL = disposable
    expect(await json(0, "migrate", "verify", "--rollback")).toMatchObject({
      migrations: [name], drift: false, rollback: true, changes: []
    })
    await expectEmpty(disposable)
    await expectEmpty(live)
    await Bun.write(path, migration + "\nselect 1 / 0;\n")
    await run(1, "migrate", "verify", "--rollback")
    await expectEmpty(disposable)
    await Bun.write(path, migration)

    await run(0, "migrate", "up")
    expect(await json(0, "check")).toMatchObject({ drift: false, changes: [] })
    await Bun.write(path, migration + "\n-- edited\n")
    expect(await json(2, "check")).toMatchObject({
      drift: true, changes: [], ledger: { checksumMismatches: [name] }
    })
    await query(live, "alter table effect_qb_migrations drop column checksum")
    expect(await json(2, "check")).toMatchObject({ ledger: { missingChecksums: [name] } })
    await run(0, "migrate", "status")
    expect(await query(live, `
      select 1 from information_schema.columns
      where table_name = 'effect_qb_migrations' and column_name = 'checksum'
    `)).toHaveLength(0)
    env.EFFECTDB_TEST_URL = ""
    expect((await run(1, "migrate", "verify", "--disposable-url", live)).stderr).toContain("empty disposable")
  } finally {
    await close()
  }
}, 90000)

test("review and rollback use numeric ledger order and never erase history when the directory is missing", async () => {
  const { workspace, live, disposable, env, run, json, query, close } = await createWorkspace()
  try {
    await Bun.write(join(workspace, "effectdb.config.ts"), `
      export default {
        db: { urlEnv: "EFFECTDB_TEST_URL" },
        source: { include: ["schema.ts"] },
        migrations: { table: '"audit.ns"."history"' },
        filter: { schemas: ["audit.ns"] }
      }
    `)
    await Bun.write(join(workspace, "schema.ts"), "export {}")
    const directory = join(workspace, "migrations")
    for (let id = 1; id <= 12; id++) {
      const name = `${String(id).padStart(4, "0")}_step.sql`
      await Bun.write(join(directory, name), id === 1 ? `-- effect-db:up
create schema if not exists "audit.ns";
create table parent (id int primary key);
create table child (pid int references parent (id) deferrable initially deferred);
-- effect-db:down
insert into child values (1);
insert into parent values (1);
set constraints all immediate;
drop table child;
drop table parent;
` : `-- effect-db:up
create table step${id} (id int);
-- effect-db:down
drop table step${id};
`)
    }
    env.EFFECTDB_DISPOSABLE_URL = disposable
    await run(0, "migrate", "status")
    await run(0, "migrate", "verify", "--rollback")
    for (const db of [live, disposable]) {
      expect(await query(db, `select to_regnamespace('"audit.ns"') as ns`)).toEqual([{ ns: null }])
    }
    await run(0, "migrate", "up")
    expect(await json(0, "check")).toMatchObject({ drift: false, ledger: { outOfOrder: [] } })
    await run(1, "migrate", "down", "--steps", "0")
    expect((await run(0, "migrate", "down", "--dry-run")).stdout).toContain("0012_step.sql")
    await run(0, "migrate", "down")
    expect(await query(live, "select to_regclass('step9')::text as a, to_regclass('step12') as b"))
      .toEqual([{ a: "step9", b: null }])
    await rename(directory, join(workspace, "moved"))
    expect((await run(1, "migrate", "repair")).stderr).toContain("is missing")
    expect(await query(live, 'select count(*)::int as n from "audit.ns".history')).toEqual([{ n: 11 }])
    await query(live, `insert into "audit.ns".history (id, name) overriding system value values (9007199254740993, 'huge')`)
    await run(1, "migrate", "status")
  } finally {
    await close()
  }
}, 90000)

test("checksum mismatches fail through Effect before any backfill", async () => {
  const mismatch = synchronizeAppliedMigrationChecksums(
    "unused_ledger",
    [{ id: 1, name: "first", checksum: null }, { id: 2, name: "second", checksum: "before" }],
    ["first", "second"].map((name) => ({ name, path: name, sql: "select 1", checksum: "after" }))
  )
  const error = await runPostgres(Effect.flip(mismatch))
  expect(String(error)).toContain("Migration checksum mismatch for 'second'")
})

test("an unqualified ledger stays outside inspected schemas when migrations change search_path", async () => {
  const { workspace, live, run, json, query, close } = await createWorkspace()
  try {
    await query(live, "create schema audit")
    const database = new URL(live).pathname.slice(1)
    await query(live, `alter database "${database}" set search_path = audit, public`)
    await Bun.write(join(workspace, "effectdb.config.ts"), `
      export default {
        db: { urlEnv: "EFFECTDB_TEST_URL" },
        source: { include: ["schema.ts"] },
        filter: { schemas: ["audit"] }
      }
    `)
    await Bun.write(join(workspace, "schema.ts"), "export {}")
    await Bun.write(join(workspace, "migrations", "0001_search_path.sql"), `-- effect-db:up
set search_path = public;
-- effect-db:down
set search_path = public;
`)
    await run(0, "migrate", "up")
    const count = "select count(*)::int as n from audit.effect_qb_migrations"
    expect(await query(live, count)).toEqual([{ n: 1 }])
    expect(await json(0, "push", "--dry-run", "--allow-destructive")).toMatchObject({ changes: [] })
    expect(await json(0, "check")).toMatchObject({ drift: false })
    expect(JSON.parse((await run(0, "snapshot")).stdout).tables).toEqual([])
    expect((await run(0, "pull", "--dry-run")).stderr).toContain("already up to date")
    await run(0, "migrate", "down")
    expect(await query(live, count)).toEqual([{ n: 0 }])
  } finally {
    await close()
  }
}, 30000)
