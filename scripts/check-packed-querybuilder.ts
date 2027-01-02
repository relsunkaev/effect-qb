import { writeDialectFixtures } from "./packed-dialect-functions.js"
import { verifyDatabaseEntries, verifyRuntimeBundles } from "./check-runtime-bundles.js"
import { build } from "esbuild"
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

const cwd = process.cwd()
const querybuilderPackageDir = join(cwd, "packages", "querybuilder")
const databasePackageDir = join(cwd, "packages", "database")
const postgresUrl = process.env.EFFECT_DB_SMOKE_POSTGRES_URL
const tsrs = join(cwd, "node_modules", ".bin", "tsrs")

const run = async (
  command: string[],
  workdir: string,
  env: Record<string, string | undefined> = process.env
) => {
  const proc = Bun.spawn(command, {
    cwd: workdir,
    env,
    stdout: "inherit",
    stderr: "inherit"
  })
  const exitCode = await proc.exited
  if (exitCode !== 0) {
    throw new Error(`Command ${command[0]} failed with exit code ${exitCode}`)
  }
}

const consumerInstallEnv = (home: string) => ({
  PATH: process.env.PATH,
  HOME: home,
  USERPROFILE: home,
  TMPDIR: tmpdir(),
  SystemRoot: process.env.SystemRoot
})

const verifyNodeFixtures = async (consumerDir: string) => {
  for (const fixture of ["packed-source-maps.mjs", "packed-imports.mjs"]) {
    await Bun.write(join(consumerDir, fixture), Bun.file(join(cwd, "scripts", "fixtures", fixture)))
    await run(["node", "--enable-source-maps", fixture], consumerDir)
  }
}

const verifyTypeExports = async (packageDir: string) => {
  const { name, exports } = await Bun.file(join(packageDir, "package.json")).json() as {
    name: string
    exports: Record<string, string | { types?: string }>
  }
  const publicModules: string[] = []
  for (const [subpath, entry] of Object.entries(exports)) {
    if (typeof entry === "string") continue
    if (!entry.types?.endsWith(".d.ts") || !await Bun.file(join(packageDir, entry.types)).exists()) {
      throw new Error(`${name} export ${subpath} must resolve to a packed declaration file`)
    }
    publicModules.push(subpath.replace(/^\./, name))
  }
  return publicModules
}

// The standalone builder must typecheck without Node globals. The CLI also
// references the PostgreSQL driver, which needs Node's stream and TLS types.
const verifyDeclarations = async (consumerDir: string, includeDatabase = false) => {
  const modules = await verifyTypeExports(join(consumerDir, "node_modules", "effect-qb"))
  if (includeDatabase) modules.push(...await verifyTypeExports(join(consumerDir, "node_modules", "effect-db")))
  await Bun.write(join(consumerDir, "public.ts"),
    modules.map((name, index) => `export * as api${index} from "${name}"`).join("\n"))
  await Bun.write(join(consumerDir, "tsconfig.public.json"), JSON.stringify({
    compilerOptions: {
      target: "ESNext",
      module: "NodeNext",
      strict: true,
      exactOptionalPropertyTypes: true,
      skipLibCheck: false,
      noEmit: true,
      types: includeDatabase ? ["node"] : []
    },
    files: ["public.ts"]
  }))
  await run([tsrs, "-p", "tsconfig.public.json"], consumerDir)
}

const verifyCompositeConsumer = async (consumerDir: string) => {
  const producers = ["direct-imports", "schema", "table-options", "writes", "statement", "query", "optins", "optins-standalone", "bulk-report", "ecosystem", "extensions"]
  const consumers = ["schema", "table-options", "statement", "query", "optins", "dialect-calls", "bulk-report", "ecosystem", "extensions"]
  for (const name of producers) {
    await Bun.write(join(consumerDir, `${name}.ts`), Bun.file(join(cwd, "scripts", "fixtures", `packed-${name}.ts`)))
  }
  const dialects = await writeDialectFixtures(consumerDir)
  producers.push(...dialects)
  const compilerOptions = {
    target: "ESNext",
    module: "NodeNext",
    strict: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: false,
    types: []
  }
  await Bun.write(join(consumerDir, "tsconfig.schema.json"), JSON.stringify({
    compilerOptions: { ...compilerOptions, composite: true, emitDeclarationOnly: true, outDir: "dist" },
    files: producers.map((name) => `${name}.ts`)
  }))
  await run([tsrs, "-p", "tsconfig.schema.json"], consumerDir)

  for (const name of producers) {
    const declaration = await Bun.file(join(consumerDir, "dist", `${name}.d.ts`)).text()
    if (/node_modules|effect-qb\/(?:dist|src)\/|\/internal\//.test(declaration)) {
      throw new Error(`Packed ${name} declaration references private package paths:\n${declaration}`)
    }
  }

  for (const name of consumers) {
    await Bun.write(join(consumerDir, `use-${name}.ts`), Bun.file(join(cwd, "scripts", "fixtures", `packed-${name}-consumer.ts`)))
  }
  consumers.push(...dialects)
  const conformanceTypes = [
    "types/table-properties-types.ts", "types/relations-types.ts", "types/lint-types.ts", "types/driver-conformance-types.ts",
    "types/postgres-citext-types.ts", "types/postgres-copy-types.ts",
    "types/postgres-vector-types.ts", "types/postgres-full-text-types.ts", "types/postgres-postgis-types.ts",
    "types/postgres-ltree-types.ts", "types/postgres-hstore-types.ts",
    "types/conformance-types.ts", "types/ddl-conformance-types.ts", "types/write-conformance-types.ts",
    "types/recursive-cte-types.ts", "types/projection-metadata-types.ts", "types/compiled-execution-types.ts",
    "types/window-defaults-types.ts", "types/json-mutation-schema-types.ts", "types/json-deep-projection-types.ts",
    "types/conditional-query-types.ts", "types/sql-features-types.ts", "types/executor-policy-types.ts",
    "types/primary-key-nullability-types.ts", "types/read-scope-types.ts", "types/row-lock-types.ts",
    "types/group-clauses-types.ts", "types/table-option-pipe-types.ts",
    "types/optional-selection-types.ts", "types/optional-selection-spread-types.ts", "types/json-schema-fidelity-types.ts",
    "types/semantic-errors-types.ts", "types/normalized-transactions-types.ts",
    "types/postgres-bulk-types.ts", "types/postgres-collections-types.ts", "types/aggregate-modifiers-types.ts",
    "types/postgres-bulk-scope-types.ts", "types/postgres-bulk-target-types.ts",
    "types/postgres-collections-path-types.ts", "types/aggregate-modifiers-validation-types.ts",
    "types/postgres-collection-default-types.ts", "types/postgres-collections-transport-types.ts",
    "types/correlated-write-aggregates-types.ts", "types/excluded-scope-types.ts", "types/structured-source-record-types.ts", "types/json-type-names-types.ts",
    "types/postgres-errors-types.ts", "types/mysql-error-catalog-types.ts", "types/driver-value-mapping-types.ts"
  ]
  for (const fixture of ["conformance/scenarios.ts", "conformance/ddl.ts", "conformance/writes.ts", ...conformanceTypes]) {
    await Bun.write(join(consumerDir, fixture), Bun.file(join(cwd, "test", "public", fixture)))
  }
  await Bun.write(join(consumerDir, "tsconfig.schema-consumer.json"), JSON.stringify({
    compilerOptions: { ...compilerOptions, noEmit: true },
    files: [...consumers.map((name) => `use-${name}.ts`), ...conformanceTypes]
  }))
  await run([tsrs, "-p", "tsconfig.schema-consumer.json"], consumerDir)
}

const packedCli = (consumerDir: string, path = process.env.PATH) => async (args: readonly string[]) => {
  const cli = Bun.spawn([
    join(consumerDir, "node_modules", ".bin", "effectdb"),
    ...args
  ], {
    cwd: consumerDir,
    env: {
      ...process.env,
      PATH: path
    },
    stdout: "pipe",
    stderr: "pipe"
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(cli.stdout).text(),
    new Response(cli.stderr).text(),
    cli.exited
  ])
  return { stdout, stderr, exitCode }
}

const verifyDryRun = async (consumerDir: string, runCli: ReturnType<typeof packedCli>) => {
  const liveWorkspace = join(consumerDir, "packed-cli-live")
  const schemaName = `pack_smoke_${crypto.randomUUID().replaceAll("-", "")}`
  await mkdir(liveWorkspace)
  await Bun.write(join(liveWorkspace, "effectdb.config.mjs"), `
import { defineConfig } from "effect-db"

export default defineConfig({
  dialect: "postgres",
  db: { urlEnv: "EFFECT_DB_SMOKE_POSTGRES_URL" },
  source: { include: ["schema.mjs"] },
  filter: { schemas: [${JSON.stringify(schemaName)}] },
  migrations: { dir: "migrations", table: ${JSON.stringify(`${schemaName}.effect_qb_migrations`)} },
  safety: { nonDestructiveDefault: true }
})
`)
  await Bun.write(join(liveWorkspace, "schema.mjs"), `
import { Column, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const db = Pg.Schema.make(${JSON.stringify(schemaName)})
const users = db.table("users", {
  id: Column.uuid()
}).pipe(Table.primaryKey((table) => table.id))

export { users }
`)
  const push = await runCli([
    "push",
    "--config",
    join(liveWorkspace, "effectdb.config.mjs"),
    "--dry-run"
  ])
  if (
    push.exitCode !== 0 ||
    !push.stdout.includes(`create schema ${schemaName}`) ||
    !push.stdout.includes(`create table ${schemaName}.users`)
  ) {
    throw new Error(`Packed effect-db CLI live smoke failed under Node.js:\n${push.stdout}${push.stderr}`)
  }
  console.log("Packed effectdb push --dry-run planned the expected PostgreSQL schema and table")
}

const verifyPnpmCli = async (effectVersion: string, packedTarball: string, packedDatabaseTarball: string) => {
  const consumerDir = await mkdtemp(join(tmpdir(), "effect-db-pnpm-smoke-"))
  try {
    const qbTarball = `file:${packedTarball}`
    await Bun.write(join(consumerDir, "pnpm-workspace.yaml"), `
nodeLinker: isolated
hoist: false
strictPeerDependencies: true
overrides:
  effect-qb: ${JSON.stringify(qbTarball)}
`)
    await Bun.write(join(consumerDir, "package.json"), JSON.stringify({
      name: "effect-db-pnpm-smoke",
      private: true,
      type: "module",
      dependencies: {
        effect: effectVersion,
        "@effect/sql-pg": effectVersion,
        "@effect/platform-node": effectVersion,
        "@effect/platform-node-shared": effectVersion,
        "effect-db": `file:${packedDatabaseTarball}`,
        "effect-qb": qbTarball
      }
    }))
    const installHome = join(consumerDir, ".install-home")
    await mkdir(installHome)
    await run([
      process.execPath, "x", "--package", "pnpm@11.25.0", "pnpm",
      "install", "--registry=https://registry.npmjs.org"
    ], consumerDir, consumerInstallEnv(installHome))

    await verifyNodeFixtures(consumerDir)
    await verifyDeclarations(consumerDir)
    await verifyCompositeConsumer(consumerDir)

    for (const modules of ["node_modules", "node_modules/.pnpm/node_modules"]) {
      if (await Bun.file(join(consumerDir, modules, "pgsql-ast-parser", "package.json")).exists()) {
        throw new Error(`pnpm hoisted the transitive parser dependency to ${modules}`)
      }
    }
    if (postgresUrl !== undefined) await verifyDryRun(consumerDir, packedCli(consumerDir))
    else await run([join(consumerDir, "node_modules", ".bin", "effectdb"), "push", "--dry-run", "--help"], consumerDir)
  } finally {
    await rm(consumerDir, { recursive: true, force: true })
  }
}

const verifyConsumer = async (effectVersion: string, packedTarball: string, packedDatabaseTarball: string) => {
  const consumerDir = await mkdtemp(join(tmpdir(), "effect-qb-pack-smoke-"))
  const nodeOnlyBinDir = join(consumerDir, ".node-bin")

  try {
    await Bun.write(join(consumerDir, "package.json"), `${JSON.stringify({
      name: "effect-qb-pack-smoke",
      private: true,
      type: "module",
      dependencies: {
        "effect": effectVersion,
        "@effect/sql-sqlite-node": effectVersion,
        "@effect/sql-mysql2": effectVersion,
        "@effect/sql-pg": effectVersion,
        "@effect/platform-node": effectVersion,
        "@effect/platform-node-shared": effectVersion,
        "effect-db": `file:${packedDatabaseTarball}`,
        "effect-qb": `file:${packedTarball}`
      },
      devDependencies: {
        "@types/node": JSON.parse(await Bun.file(join(cwd, "package.json")).text()).devDependencies["@types/node"]
      },
      overrides: {
        "effect-qb": `file:${packedTarball}`
      }
    }, null, 2)}\n`)

    await Bun.write(join(consumerDir, "tsconfig.json"), `${JSON.stringify({
      compilerOptions: {
        target: "ESNext",
        module: "Preserve",
        moduleResolution: "bundler",
        moduleDetection: "force",
        allowImportingTsExtensions: true,
        verbatimModuleSyntax: true,
        strict: true,
        exactOptionalPropertyTypes: true,
        types: ["node"],
        noEmit: true,
        skipLibCheck: true
      },
      include: ["index.ts", "node-sqlite.ts", "optins-runtime.ts", "bulk-report-runtime.ts", "extensions-runtime.ts", "conformance/node.ts"]
    }, null, 2)}\n`)

    await Bun.write(join(consumerDir, "index.ts"), [
      'import { Check, Column, ForeignKey, Function, Index, Json, PrimaryKey, Query, Scalar, Table, Unique } from "effect-qb"',
      'import * as Pg from "effect-qb/postgres"',
      'import { defineConfig } from "effect-db"',
      'import * as Schema from "effect/Schema"',
      'import { tableKey } from "effect-qb/postgres/metadata"',
      "",
      'const standardUsers = Table.make("standard_users", {',
      "  id: Column.uuid().pipe(Column.primaryKey),",
      "  email: Column.text()",
      "})",
      "",
      "const standardPlan = Query.select({",
      "  id: standardUsers.id,",
      '  email: Function.concat(standardUsers.email, "")',
      "}).pipe(Query.from(standardUsers))",
      "",
      'const users = Table.make("users", {',
      "  id: Column.uuid().pipe(Column.primaryKey),",
      "  email: Column.text()",
      "})",
      'const memberships = Table.make("memberships", {',
      "  id: Column.uuid().pipe(Column.primaryKey),",
      "  userId: Column.uuid(),",
      "  role: Column.text()",
      "}).pipe(",
      '  Check.make("memberships_role_check", (table) => Query.neq(table.role, ""))',
      ").pipe(",
      '  PrimaryKey.make((table) => table.id, PrimaryKey.named("memberships_pkey")),',
      '  Unique.make((table) => [table.userId, table.role]).pipe(Unique.named("memberships_user_role_key")),',
      '  Index.make((table) => table.role).pipe(Index.named("memberships_role_idx"), Pg.Index.using("btree")),',
      '  ForeignKey.make((table) => table.userId, () => users.id).pipe(ForeignKey.onDelete("cascade"))',
      ")",
      "",
      "const plan = Query.select({ id: users.id }).pipe(Query.from(users))",
      "const config = defineConfig({",
      '  dialect: "postgres",',
      '  db: { url: "postgres://localhost/db" },',
      '  source: { include: ["src/**/*.ts"] },',
      '  migrations: { dir: "migrations", table: "effect_qb_migrations" },',
      "  safety: { nonDestructiveDefault: true }",
      "})",
      "const userSelectSchema = Table.selectSchema(users)",
      "const membershipSelectSchema = Table.selectSchema(memberships)",
      "const userInsertSchema = Table.insertSchema(users)",
      "const userUpdateSchema = Table.updateSchema(users)",
      "const userLegacySelectSchema = users.schemas.select",
      "type PackedUserInsert = Schema.Schema.Type<typeof userInsertSchema>",
      'const packedUserInsert: PackedUserInsert = { id: "11111111-1111-1111-1111-111111111111", email: "packed@example.com" }',
      "type PackedUserUpdate = Schema.Schema.Type<typeof userUpdateSchema>",
      'const packedUserUpdate: PackedUserUpdate = { email: "next@example.com" }',
      'const key = tableKey("public", "users")',
      'const dotted = Table.make("a.b", { status: Column.text() })',
      'const split = Table.make("a", { "b.status": Column.text() })',
      'const posts = Table.make("posts", {',
      "  id: Column.uuid().pipe(Column.primaryKey),",
      "  title: Column.text().pipe(Column.nullable)",
      "})",
      "const dottedPlan = Query.select({",
      "  id: users.id,",
      '  splitStatus: split["b.status"],',
      "  dottedStatus: dotted.status",
      "}).pipe(",
      "  Query.from(users),",
      '  Query.leftJoin(split, Query.eq(split["b.status"], "right")),',
      '  Query.leftJoin(dotted, Query.eq(dotted.status, "left")),',
      "  Query.where(Query.isNotNull(dotted.status))",
      ")",
      "type DottedRow = Query.ResultRow<typeof dottedPlan>",
      'const splitCanBeNull: DottedRow["splitStatus"] = null',
      'const dottedRequired: Exclude<DottedRow["dottedStatus"], null> = "left"',
      "const valuesSource = Query.values([",
      '  { id: Query.literal(1), title: Query.literal("first") },',
      "  { id: Query.literal(2), title: Query.literal(null) }",
      ']).pipe(Query.as("seed"))',
      "const filteredValues = Query.select({",
      "  title: valuesSource.title",
      "}).pipe(",
      "  Query.where(Query.isNotNull(valuesSource.title))",
      ")",
      "type FilteredValuesRow = Query.ResultRow<typeof filteredValues>",
      'const filteredValueTitle: Exclude<FilteredValuesRow["title"], null> = "first"',
      "const titledPosts = Query.select({ title: posts.title }).pipe(",
      "  Query.from(posts),",
      "  Query.where(Query.isNotNull(posts.title))",
      ")",
      "const archivedTitledPosts = Query.select({ title: posts.title }).pipe(",
      "  Query.from(posts),",
      "  Query.where(Query.isNotNull(posts.title))",
      ")",
      "const titledUnion = Query.unionAll(titledPosts, archivedTitledPosts)",
      "type TitledUnionRow = Query.ResultRow<typeof titledUnion>",
      'const unionTitle: Exclude<TitledUnionRow["title"], null> = "first"',
      "const jsonDocs = Table.make(\"json_docs\", {",
      "  id: Column.uuid().pipe(Column.primaryKey),",
      "  payload: Column.json(Schema.Struct({",
      "    profile: Schema.Struct({",
      "      pair: Schema.Tuple([Schema.String, Schema.Number])",
      "    })",
      "  }))",
      "})",
      "const lastPairValue = jsonDocs.payload.pipe(Json.key(\"profile\"), Json.key(\"pair\"), Json.index(-1))",
      "const updatedPair = jsonDocs.payload.pipe(Json.key(\"profile\"), Json.key(\"pair\"), Json.index(-1), Json.set(true))",
      "const jsonDocsSelectSchema = Table.selectSchema(jsonDocs)",
      "type JsonDocSelect = Schema.Schema.Type<typeof jsonDocsSelectSchema>",
      "declare const jsonDocSelect: JsonDocSelect",
      "const jsonDocPair: readonly [string, number] = jsonDocSelect.payload.profile.pair",
      "type LastPairValue = Scalar.RuntimeOf<typeof lastPairValue>",
      "type UpdatedPair = Scalar.RuntimeOf<typeof updatedPair>",
      "const lastPairValueRuntime: LastPairValue = 1",
      "declare const updatedPairRuntime: UpdatedPair",
      "const updatedPairTail: boolean = updatedPairRuntime.profile.pair[1]",
      "",
      "void standardPlan",
      "void plan",
      "void config",
      "void userSelectSchema",
      "void userLegacySelectSchema",
      "void packedUserInsert",
      "void packedUserUpdate",
      "void key",
      "void dottedPlan",
      "void splitCanBeNull",
      "void dottedRequired",
      "void filteredValues",
      "void filteredValueTitle",
      "void titledUnion",
      "void unionTitle",
      "void lastPairValue",
      "void updatedPair",
      "void jsonDocPair",
      "void lastPairValueRuntime",
      "void updatedPairTail",
      ""
    ].join("\n"))

    // A public-package consumer must not inherit the developer's registry
    // credentials, global Bun config, or mutable package cache.
    const installHome = join(consumerDir, ".install-home")
    await mkdir(installHome)
    await run([
      process.execPath, "install", "--no-save",
      "--registry=https://registry.npmjs.org",
      `--cache-dir=${join(installHome, "cache")}`
    ], consumerDir, consumerInstallEnv(installHome))
    // Bun warns on incompatible peers without failing the install.
    await run(["bunx", "npm", "ls", "effect", "--all"], consumerDir)
    await Bun.write(join(consumerDir, "node-sqlite.ts"), await Bun.file(join(cwd, "scripts", "fixtures", "node-sqlite.ts")).text())
    for (const name of ["optins-runtime", "bulk-report-runtime", "extensions-runtime"]) {
      await Bun.write(join(consumerDir, `${name}.ts`), Bun.file(join(cwd, "scripts", "fixtures", `packed-${name}.ts`)))
    }
    console.log(`Checking packed consumers on Effect ${effectVersion}`)
    const installedQuerybuilder = join(consumerDir, "node_modules", "effect-qb")
    await verifyNodeFixtures(consumerDir)
    await verifyDeclarations(consumerDir, true)
    console.log(await verifyRuntimeBundles(installedQuerybuilder))
    console.log(await verifyDatabaseEntries(join(consumerDir, "node_modules", "effect-db")))
    await verifyCompositeConsumer(consumerDir)
    for (const fixture of ["live.ts", "live-write.ts", "live-ddl.ts", "node.ts"]) {
      await Bun.write(join(consumerDir, "conformance", fixture), Bun.file(join(cwd, "test", "public", "conformance", fixture)))
    }
    await run([tsrs, "-p", "tsconfig.json"], consumerDir)

    const nodePath = Bun.which("node")
    if (nodePath === null) {
      throw new Error("Node.js is required for the packed effect-db smoke test")
    }
    await mkdir(nodeOnlyBinDir)
    await symlink(nodePath, join(nodeOnlyBinDir, "node"))
    await Bun.write(join(consumerDir, "node-smoke.mjs"), `
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { loadPostgresConfig } from "effect-db"
import * as Catalog from "effect-db/postgres/catalog"
import { applyMigrationFiles, readMigrationFiles, writeMigrationFile } from "effect-db/postgres/migrate"
import { applyPullPlan } from "effect-db/postgres/pull"
import { Column, Table } from "effect-qb"
import { fromDiscoveredValues } from "effect-qb/postgres/metadata"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"

const table = Table.make("samples", { id: Column.int().pipe(Column.primaryKey) })
const snapshot = Catalog.encode(Catalog.fromModel(fromDiscoveredValues([table])))
const restored = Catalog.toModel(Catalog.decode(snapshot))
if (restored.tables[0]?.name !== "samples" || restored.tables[0]?.columns[0]?.name !== "id") {
  throw new Error("packed PostgreSQL catalog did not round-trip querybuilder metadata")
}

// Exercise the private WASM parser through the packed migration API under Node.
const executed = []
await Effect.runPromise(applyMigrationFiles("ledger", [{
  name: "0001_packed.sql", checksum: "packed", sql: "SELECT 'é😀;'; DO $$ BEGIN RAISE NOTICE 'a;b'; END $$;"
}]).pipe(Effect.provideService(SqlClient.SqlClient, {
  unsafe: (sql) => Effect.sync(() => { executed.push(sql.trim()); return [] })
})))
if (executed.length !== 3 || executed[0] !== "SELECT 'é😀;'" || executed[1] !== "DO $$ BEGIN RAISE NOTICE 'a;b'; END $$") {
  throw new Error("packed PostgreSQL script parser failed under Node.js")
}

const workspace = join(process.cwd(), "node-runtime-workspace")
await mkdir(workspace)
await writeFile(join(workspace, "effectdb.config.ts"), \`import { defineConfig } from "effect-db"

const config = {
  dialect: "postgres",
  db: { url: "postgres://localhost/effect_db" },
  source: { include: ["src/**/*.ts"] },
  migrations: { dir: "migrations", table: "effect_qb_migrations" },
  safety: { nonDestructiveDefault: true }
} satisfies Parameters<typeof defineConfig>[0]

export default defineConfig(config)\n\`)
const loaded = await loadPostgresConfig(workspace)
if (loaded.config.dialect !== "postgres") throw new Error("failed to load config under Node.js")

const migrationsDir = join(workspace, "migrations")
await writeMigrationFile(migrationsDir, "node runtime", [])
const migrations = await readMigrationFiles(migrationsDir)
if (migrations.length !== 1) throw new Error("failed to read migrations under Node.js")

const pulledPath = join(workspace, "src", "schema.ts")
await applyPullPlan({ updates: [{ filePath: pulledPath, before: "", after: "export {}\\n" }] })
if (await readFile(pulledPath, "utf8") !== "export {}\\n") throw new Error("failed to apply pull plan under Node.js")
`)
    await run([nodePath, "node-smoke.mjs"], consumerDir)
    const runtimeFixtures = ["node-sqlite", "optins-runtime", "conformance/node"]
    if (postgresUrl !== undefined) runtimeFixtures.push("bulk-report-runtime")
    if (postgresUrl && process.env.EFFECT_QB_COMPOSE_FIXTURES === "1") runtimeFixtures.push("extensions-runtime")
    for (const fixture of runtimeFixtures) {
      await build({
        entryPoints: [join(consumerDir, `${fixture}.ts`)],
        outfile: join(consumerDir, `${fixture}.mjs`),
        platform: "node",
        format: "esm",
        bundle: true,
        packages: "external"
      })
      await run([nodePath, `${fixture}.mjs`], consumerDir)
    }
    const runCli = packedCli(consumerDir, nodeOnlyBinDir)
    const help = await runCli(["--help"])
    if (help.exitCode !== 0 || !help.stdout.includes("effectdb")) {
      throw new Error(`Packed effect-db CLI failed under Node.js:\n${help.stdout}${help.stderr}`)
    }

    if (postgresUrl !== undefined) {
      await Bun.write(join(consumerDir, "postgres-transaction.mjs"), `
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { PgClient } from "@effect/sql-pg"
import { Errors, Executor } from "effect-qb/postgres"

let bodySucceeded = false
const result = await Effect.runPromise(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql.unsafe("show transaction_isolation")
  if (rows[0]?.transaction_isolation !== "serializable") throw new Error("unexpected isolation level")
  yield* sql.unsafe("create temporary table pack_commit_failure (id int) on commit drop")
  yield* sql.unsafe("create function pg_temp.pack_commit_failure() returns trigger language plpgsql as $$ begin raise exception using errcode = '40001', message = 'pack commit test'; end $$")
  yield* sql.unsafe("create constraint trigger pack_commit_failure after insert on pack_commit_failure deferrable initially deferred for each row execute function pg_temp.pack_commit_failure()")
  yield* sql.unsafe("insert into pack_commit_failure values (1)")
  bodySucceeded = true
}).pipe(
  Executor.withTransaction({ isolationLevel: "serializable" }),
  Effect.result,
  Effect.provide(PgClient.layer({ url: Redacted.make(${JSON.stringify(postgresUrl)}) }))
))
if (!bodySucceeded || !Result.isFailure(result) || !(result.failure instanceof Errors.SerializationFailureError)) {
  throw new Error("packed transaction did not surface a typed COMMIT serialization failure")
}
`)
      await run([nodePath, "postgres-transaction.mjs"], consumerDir)
      await verifyDryRun(consumerDir, runCli)
    }
  } finally {
    await rm(consumerDir, { recursive: true, force: true })
  }
}

const effectMatrix = ["4.0.x", "4.1.x", "4.2.x"] as const
const packDir = await mkdtemp(join(tmpdir(), "effect-qb-artifacts-"))
try {
  const packedTarball = join(packDir, "effect-qb.tgz")
  const packedDatabaseTarball = join(packDir, "effect-db.tgz")
  // Publish runs bun pm pack directly, without the .bin paths added by bun run.
  const packEnv = {
    ...process.env,
    PATH: process.env.PATH?.split(delimiter).filter(dir => !dir.endsWith(join("node_modules", ".bin"))).join(delimiter)
  }
  await run(["bun", "pm", "pack", "--filename", packedTarball, "--quiet"], querybuilderPackageDir, packEnv)
  await run(["bun", "pm", "pack", "--filename", packedDatabaseTarball, "--quiet"], databasePackageDir, packEnv)
  // bun pm view needs a manifest. Resolve outside the developer's workspace.
  await Bun.write(join(packDir, "package.json"), "{}")
  for (const range of effectMatrix) {
    // Resolve once so every driver and both package managers use the same patch.
    const version = (await Bun.$`${process.execPath} pm view effect@${range} version --registry=https://registry.npmjs.org`
      .cwd(packDir).env(consumerInstallEnv(packDir)).text()).trim()
    if (!/^\d+\.\d+\.\d+$/.test(version) || !Bun.semver.satisfies(version, range)) {
      throw new Error(`Expected one stable Effect ${range} version, got ${version}`)
    }
    if (range === "4.1.x") await verifyPnpmCli(version, packedTarball, packedDatabaseTarball)
    await verifyConsumer(version, packedTarball, packedDatabaseTarball)
  }
} finally {
  await rm(packDir, { recursive: true, force: true })
}
