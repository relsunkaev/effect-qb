import { mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: "boolean" }, extended: { type: "boolean" }, "single-checker": { type: "boolean" } }
})
const traceDir = positionals[0] === undefined ? undefined : resolve(positionals[0])
const checkerArgs = values["single-checker"] ? ["--checkers", "1"] : []
const compiler = resolve("node_modules/.bin/tsrs")
const benchDir = await mkdtemp(join(tmpdir(), "effect-qb-type-bench-"))

const imports = [
  'import { Column, Query, Table } from "effect-qb"',
  'import * as Schema from "effect/Schema"'
]
const tables = Array.from({ length: 24 }, (_, i) => `
const table${i} = Table.make("table${i}", {
  id: Column.int().pipe(Column.primaryKey),
  ownerId: Column.int(),
  name: Column.text(),
  active: Column.boolean(),
  payload: Column.json(codec)
})`)
const schema = [...imports, "const codec = Schema.Struct({ count: Schema.NumberFromString, name: Schema.String })", ...tables]
const queries = tables.map((_, i) => {
  const first = (i + 1) % tables.length
  const second = (i + 2) % tables.length
  const joins = [1, 2, 3, 4].map((offset) => (i + offset) % tables.length).map((j) =>
    `  Query.leftJoin(table${j}, Query.eq(table${i}.id, table${j}.ownerId)),`)
  return `
const query${i} = Query.select({ id: table${i}.id, name: table${first}.name, count: table${second}.payload.count }).pipe(
  Query.from(table${i}),
${joins.join("\n")}
  Query.where(Query.isNotNull(table${first}.name))
)
declare const row${i}: Query.ResultRow<typeof query${i}>
const name${i}: string = row${i}.name`
})

// Keep the original five workloads identical for before/after comparisons.
const workloads = {
  postgres: [...imports, 'import * as Pg from "effect-qb/postgres"', "void [Column, Query, Table, Schema, Pg]"],
  mysql: [...imports, 'import * as My from "effect-qb/mysql"', "void [Column, Query, Table, Schema, My]"],
  schema,
  sixQueries: [...schema, ...queries.slice(0, 6)],
  twentyFourQueries: [...schema, ...queries]
}

// A match at the end requires all ancestors. A missing first match
// rules out every descendant. Use aliases to exercise binding identity.
const joinChain = () => [
  ...imports,
  'const nodes = Table.make("nodes", { id: Column.int(), parentId: Column.int(), title: Column.text() })',
  ...Array.from({ length: 97 }, (_, i) => `const t${i} = Table.alias(nodes, "node${i}")`),
  "const q0 = Query.select({ first: t1.title, last: t96.title }).pipe(Query.from(t0))",
  ...Array.from({ length: 12 }, (_, group) => {
    const start = group * 8
    const joins = Array.from({ length: 8 }, (_, offset) => {
      const i = start + offset
      return `  Query.leftJoin(t${i + 1}, Query.eq(t${i}.id, t${i + 1}.parentId)),`
    })
    return `const q${start + 8} = q${start}.pipe(\n${joins.join("\n")}\n)`
  }),
  `const found = q96.pipe(Query.where(Query.isNotNull(t96.title)))
const missing = q96.pipe(Query.where(Query.isNull(t1.id)))
declare const present: Query.ResultRow<typeof found>
declare const absent: Query.ResultRow<typeof missing>
const first: string = present.first
const last: null = absent.last
// @ts-expect-error the first match is required
const noFirst: null = present.first
// @ts-expect-error the last match is impossible
const hasLast: string = absent.last`
]

// Measure correlated subqueries that read the same CTE in a predicate and a projection.
// The inferred schema must retain scalar-subquery nullability through a set operation.
const nested = [...schema, `
const owned = Query.select({ id: table1.id, ownerId: table1.ownerId }).pipe(
  Query.from(table1), Query.with("owned")
)
const matches = Query.select({ id: owned.id }).pipe(
  Query.from(owned), Query.where(Query.eq(owned.ownerId, table0.id))
)
const branch = Query.select({
  id: table0.id,
  found: Query.exists(matches),
  first: Query.scalar(matches.pipe(Query.orderBy(owned.id), Query.limit(1)))
}).pipe(Query.from(table0))
const combined = Query.unionAll(branch, branch.pipe(Query.where(Query.eq(table0.active, true))))
const schema = Query.resultSchema(combined)
declare const row: typeof schema.Type
const found: boolean = row.found
const first: number | null = row.first
// @ts-expect-error a scalar subquery may return no rows
const required: number = row.first
`]

// Instantiate the table helpers on 100 different tables, including a wide one.
// Generate actual fields rather than measuring a mapped type that describes them.
const largeSchema = () => [
  ...imports,
  ...Array.from({ length: 100 }, (_, i) => {
    const fields = Array.from({ length: i === 0 ? 128 : 24 }, (_, j) =>
      `  field${j}: ${j % 2 ? "Column.int()" : "Column.text().pipe(Column.nullable)"}`)
    return `const t${i} = Table.make("records_${i}", {
  id: Column.int().pipe(Column.primaryKey),
${fields.join(",\n")}
})
declare const item${i}: Table.InsertOf<typeof t${i}>
const number${i}: number = item${i}.field23`
  }),
  "const last: number = item0.field127",
  "// @ts-expect-error the final nullable column is optional on insert",
  "const required: string = item0.field126"
]

// Exercise both the direct column map and path-based alias validation.
const wideProjection = () => [
  ...imports,
  'const products = Table.make("products", {',
  ...Array.from({ length: 256 }, (_, i) =>
    `  p${i}: ${i % 2 ? "Column.int()" : "Column.text().pipe(Column.nullable)"},`),
  `})
const flat = Query.select(products.columns).pipe(Query.from(products))
const nested = Query.select({ product: products.columns }).pipe(Query.from(products))
declare const a: Query.ResultRow<typeof flat>
declare const b: Query.ResultRow<typeof nested>
const id: number = a.p255
const nestedId: number = b.product.p255
// @ts-expect-error the nullable column stays nullable inside a nested projection
const required: string = b.product.p254
// @ts-expect-error an explicit alias collides with the last nested path
Query.select({ product: products.columns, other: Query.as(products.p1, "product__p255") })`
]

const recursiveCte = [...imports, `
import { Function as F } from "effect-qb"
const sequence = Query.withRecursive(Query.select({ n: Query.literal(1) }), "seq", self =>
  Query.select({ n: F.add(self.n, 1) }).pipe(Query.from(self), Query.where(Query.lt(self.n, 3)))
)
const read = Query.select({ n: sequence.n }).pipe(Query.from(sequence))
declare const row: Query.ResultRow<typeof read>
const value: number = row.n
// @ts-expect-error recursion widens the literal to number and preserves its type
const wrong: string = row.n
`]

// Each literal exercises exact row checking. Array.from in the measured
// program would infer a single element type regardless of the batch size.
const bulkInsert = () => [
  ...imports,
  'import * as Pg from "effect-qb/postgres"',
  `const events = Table.make("events", {
  id: Column.int().pipe(Column.primaryKey),
  name: Column.text(),
  payload: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
})
const rows = [`,
  ...Array.from({ length: 128 }, (_, i) => `  { id: ${i}, name: "event_${i}", payload: { count: ${i} } },`),
  `] as const
Pg.Executor.insertMany(events, rows)
const batch: readonly Table.InsertOf<typeof events>[] = rows
Pg.Executor.insertMany(events, batch)
// @ts-expect-error even the last row requires a decoded number
Pg.Executor.insertMany(events, [...rows, { id: 128, name: "bad", payload: { count: "1" } }])`
]

const publicImports = async () => {
  const imports: string[] = []
  const modules: string[] = []
  for (const dir of ["querybuilder", "database"]) {
    const manifest = await Bun.file(`packages/${dir}/package.json`).json()
    for (const key of Object.keys(manifest.exports)) {
      const path = JSON.stringify(key.replace(/^\./, manifest.name))
      const namespace = `api${imports.length}`
      imports.push(key === "./package.json"
        ? `import ${namespace} from ${path} with { type: "json" }`
        : `import * as ${namespace} from ${path}`)
      modules.push(`  ${path}: typeof ${namespace}`)
    }
  }
  // An unused namespace re-export on its own costs zero instantiations.
  // Enumerate the public names so each entry point is actually inspected.
  return [...imports, "type Modules = {", ...modules, "}", `
type PublicName = {
  [Path in keyof Modules]: \`\${Path}:\${keyof Modules[Path] & string}\`
}[keyof Modules]
const query: PublicName = "effect-qb:Query"
const config: PublicName = "effect-db:defineConfig"
// @ts-expect-error a database CLI export cannot be imported from the query builder
const wrong: PublicName = "effect-qb:defineConfig"`]
}

// Exercise the same exported tables, queries, statements and bulk writes that
// packed consumers must be able to publish in their own declaration files.
const declarations = ["schema", "query", "writes", "statement"]
const declarationProject = async () => {
  for (const name of declarations) {
    await Bun.write(join(benchDir, "consumer", `${name}.ts`), Bun.file(`scripts/fixtures/packed-${name}.ts`))
  }
  return declarations.map(name => `export * as ${name} from "./consumer/${name}.js"`)
}

// Gate both the number of types created and generic instantiations. Leave
// more headroom on timing because it depends on the host.
const budgets: Record<string, { types: number; instantiations: number }> = {
  postgres: { types: 2000, instantiations: 500 },
  mysql: { types: 2000, instantiations: 500 },
  schema: { types: 4400, instantiations: 10200 },
  // Keep both four-join workloads within their 0.27.0 type and instantiation counts.
  sixQueries: { types: 15000, instantiations: 78000 },
  twentyFourQueries: { types: 27500, instantiations: 230000 },
  joinChain: { types: 31000, instantiations: 340000 },
  composition: { types: 32500, instantiations: 130000 },
  nested: { types: 19000, instantiations: 80000 },
  errors: { types: 9500, instantiations: 2100 },
  wideProjection: { types: 15500, instantiations: 160000 },
  recursiveCte: { types: 11000, instantiations: 37000 },
  largeSchema: { types: 15000, instantiations: 140000 },
  deepJson: { types: 15000, instantiations: 58000 },
  bulkInsert: { types: 51000, instantiations: 20000 },
  mutations: { types: 17500, instantiations: 56000 },
  nestedCtes: { types: 17500, instantiations: 91000 },
  // PublicName enumerates five instantiations per package entry.
  publicImports: { types: 1700, instantiations: 32 * 5 },
  declarations: { types: 100000, instantiations: 430000 },
  combined: { types: 205000, instantiations: 1100000 }
}

const checkBudget = (name: string, value: number, maximum: number) => {
  if (values.check && !(value <= maximum)) {
    throw new Error(`${name} exceeds benchmark budget: ${value} > ${maximum}`)
  }
}

const runCompiler = async (command: string[]) => {
  const proc = Bun.spawn(command, { cwd: benchDir, stdout: "pipe", stderr: "inherit" })
  const output = await new Response(proc.stdout).text()
  if (await proc.exited !== 0) throw new Error(output)
  return output
}

const commonMetrics = ["Types", "Instantiations", "Memory used", "Check time", "Total time"]

// A compilation that only imports one extension must not load another's declarations.
// Check the real package resolver rather than assuming the entry points are independent.
const extensions = ["vector", "full-text", "postgis", "ltree", "hstore"]
const checkIsolatedImports = async () => {
  for (const name of ["effect-qb", "effect-qb/postgres", ...extensions.map(key => `effect-qb/postgres/${key}`)]) {
    await Bun.write(join(benchDir, "isolated.ts"), `export * as api from "${name}"\n`)
    const files = (await runCompiler([compiler, "--module", "NodeNext", "--listFilesOnly", "isolated.ts"]))
      .replaceAll("\\", "/").split(/\r?\n/)
    for (const key of extensions) {
      const loaded = files.some(file => file.endsWith(`/dist/postgres/${key}.d.ts`))
      if (loaded !== (name === `effect-qb/postgres/${key}`)) {
        throw new Error(`Importing ${name} ${loaded ? "also loaded" : "did not load"} ${key} declarations`)
      }
    }
  }
}

try {
  await symlink(resolve("node_modules"), join(benchDir, "node_modules"), "dir")
  await Bun.write(join(benchDir, "package.json"), '{"type":"module"}\n')
  console.log((await runCompiler([compiler, "--version"])).trim())
  const entries = Object.entries(workloads)
  const combined: string[] = []
  if (values.extended) {
    entries.push(["composition", [await Bun.file("scripts/fixtures/query-composition-benchmark.ts").text()]])
    entries.push(["nested", nested])
    entries.push(["errors", [await Bun.file("scripts/fixtures/error-narrowing-benchmark.ts").text()]])
    entries.push(["largeSchema", largeSchema()])
    entries.push(["deepJson", [await Bun.file("scripts/fixtures/deep-json-benchmark.ts").text()]])
    entries.push(["bulkInsert", bulkInsert()])
    entries.push(["mutations", [await Bun.file("scripts/fixtures/mutation-benchmark.ts").text()]])
    entries.push(["nestedCtes", [await Bun.file("scripts/fixtures/nested-cte-benchmark.ts").text()]])
    entries.push(["publicImports", await publicImports()])
    entries.push(["declarations", await declarationProject()])
    // Freeze the original 15 consumers in one program so they share types
    // and imports. Keep newer stress tests out of that comparison.
    for (const [name] of entries) combined.push(`${name}.ts`)
    entries.push(["wideProjection", wideProjection()])
    entries.push(["recursiveCte", recursiveCte])
    entries.push(["joinChain", joinChain()])
  }
  if (values.check) {
    await checkIsolatedImports()
    for (const [name, maximum] of Object.entries({ querybuilder: 2450000, database: 50000 })) {
      const cwd = resolve("packages", name, "dist")
      let bytes = 0
      for (const file of new Bun.Glob("**/*.d.ts").scanSync({ cwd })) bytes += Bun.file(join(cwd, file)).size
      if (!bytes) throw new Error(`Build ${name} before benchmarking`)
      console.log(`${name} declaration bytes`, bytes)
      // Keep the existing limit on the rest of the package. Charge each opt-in
      // module for both its original declarations and its public callable aliases.
      if (name === "querybuilder") {
        for (const key of extensions) {
          const size = Bun.file(join(cwd, `postgres/${key}.d.ts`)).size +
            Bun.file(join(cwd, `public/postgres/${key}.d.ts`)).size
          console.log(`${key} declaration bytes`, size)
          checkBudget(`${key} declaration bytes`, size, 10000)
          bytes -= size
        }
      }
      checkBudget(`${name} declaration bytes`, bytes, maximum)
    }
  }
  const projects = entries.map(([name]) => ({ name, files: [`${name}.ts`] }))
  if (values.extended) projects.push({ name: "combined", files: combined })
  for (const [name, source] of entries) {
    await Bun.write(join(benchDir, `${name}.ts`), source.join("\n") + "\n")
  }
  for (const { name, files } of projects) {
    const project = `${name}.json`
    const emit = name === "declarations"
    const metrics = emit ? [...commonMetrics, "Emit time"] : commonMetrics
    await Bun.write(join(benchDir, project), JSON.stringify({
      compilerOptions: {
        target: "ESNext",
        module: "NodeNext",
        strict: true,
        skipLibCheck: true,
        exactOptionalPropertyTypes: true,
        types: [],
        ...(emit ? { declaration: true, emitDeclarationOnly: true, outDir: "dist" } : { noEmit: true })
      },
      files
    }))
    const samples: number[][] = []
    for (let i = 0; i < 5; i++) {
      const output = await runCompiler([compiler, "-p", project, "--extendedDiagnostics", ...checkerArgs])
      samples.push(metrics.map((metric) => {
        const match = output.match(new RegExp(`^${metric}:\\s*(\\d+(?:\\.\\d+)?)`, "m"))
        if (match === null) throw new Error(`Missing ${metric} in compiler diagnostics`)
        return Number(match[1])
      }))
    }
    const median = Object.fromEntries(metrics.map((metric, index) =>
      [metric, samples.map((sample) => sample[index]!).sort((a, b) => a - b)[2]!]))
    if (emit) {
      let bytes = 0
      for (const file of [name, ...declarations.map(source => `consumer/${source}`)]) {
        const declaration = Bun.file(join(benchDir, "dist", `${file}.d.ts`))
        if (!declaration.size) throw new Error(`Missing declarations for ${file}`)
        bytes += declaration.size
      }
      median["Declaration bytes"] = bytes
      checkBudget("consumer declaration bytes", bytes, 145000)
      checkBudget("median declaration emit time (s)", median["Emit time"]!, 1)
    }
    console.log(name, median)
    const budget = budgets[name]
    if (!budget) throw new Error(`Missing benchmark budget for ${name}`)
    checkBudget(`${name} types`, median.Types!, budget.types)
    checkBudget(`${name} instantiations`, median.Instantiations!, budget.instantiations)
    // The emitting project holds the inferred shapes of all four packed
    // consumer modules together. Keep check-only workloads on their old limits.
    checkBudget(`${name} memory (KiB)`, median["Memory used"]!, (emit ? 320 : 256) * 1024)
    // Structural counts catch small changes. A separate time limit catches
    // compiler slowdowns even when the same number of types are instantiated.
    checkBudget(`${name} median check time (s)`, median["Check time"]!, emit ? 2 : 1)
    if (name === "publicImports") checkBudget("median import total time (s)", median["Total time"]!, 1)
  }
  if (traceDir !== undefined) {
    // TSRS accepts --generateTrace but does not write a trace.
    const tsgo = resolve("node_modules/.bin/tsgo")
    await runCompiler([tsgo, "-p", "twentyFourQueries.json", "--generateTrace", traceDir])
    await Bun.write(join(traceDir, "consumer.ts"), workloads.twentyFourQueries.join("\n") + "\n")
  }
} finally {
  await rm(benchDir, { recursive: true, force: true })
}
