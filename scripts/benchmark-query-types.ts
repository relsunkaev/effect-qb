import { mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: "boolean" }, extended: { type: "boolean" } }
})
const traceDir = positionals[0] === undefined ? undefined : resolve(positionals[0])
const compiler = resolve("node_modules/.bin/tsgo")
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

// Deterministic compiler work is a gate. Timing is diagnostic and machine dependent.
const maxInstantiations: Record<string, number> = {
  postgres: 500,
  mysql: 500,
  schema: 16000,
  sixQueries: 122000,
  twentyFourQueries: 360000,
  composition: 180000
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

const metrics = ["Instantiations", "Memory used", "Check time", "Total time"]

try {
  await symlink(resolve("node_modules"), join(benchDir, "node_modules"), "dir")
  await Bun.write(join(benchDir, "package.json"), '{"type":"module"}\n')
  console.log((await runCompiler([compiler, "--version"])).trim())
  const entries = Object.entries(workloads)
  if (values.extended) entries.push(["composition", [await Bun.file("scripts/fixtures/query-composition-benchmark.ts").text()]])
  if (values.check) {
    const cwd = resolve("packages/querybuilder/dist")
    let bytes = 0
    for (const file of new Bun.Glob("**/*.d.ts").scanSync({ cwd })) bytes += Bun.file(join(cwd, file)).size
    if (!bytes) throw new Error("Build the package before benchmarking")
    console.log("Declaration bytes", bytes)
    checkBudget("Declaration bytes", bytes, 3000000)
  }
  for (const [name, source] of entries) {
    const project = `${name}.json`
    await Bun.write(join(benchDir, `${name}.ts`), source.join("\n") + "\n")
    await Bun.write(join(benchDir, project), JSON.stringify({
      compilerOptions: {
        target: "ESNext",
        module: "NodeNext",
        strict: true,
        skipLibCheck: true,
        exactOptionalPropertyTypes: true,
        types: [],
        noEmit: true
      },
      files: [`./${name}.ts`]
    }))
    const samples: number[][] = []
    for (let i = 0; i < 5; i++) {
      const output = await runCompiler([compiler, "-p", project, "--extendedDiagnostics"])
      samples.push(metrics.map((metric) => {
        const match = output.match(new RegExp(`^${metric}:\\s*(\\d+(?:\\.\\d+)?)`, "m"))
        if (match === null) throw new Error(`Missing ${metric} in compiler diagnostics`)
        return Number(match[1])
      }))
    }
    const median = Object.fromEntries(metrics.map((metric, index) =>
      [metric, samples.map((sample) => sample[index]!).sort((a, b) => a - b)[2]!]))
    console.log(name, median)
    checkBudget(`${name} instantiations`, median.Instantiations!, maxInstantiations[name]!)
    checkBudget(`${name} memory (KiB)`, median["Memory used"]!, 256 * 1024)
  }
  if (traceDir !== undefined) {
    // The native compiler supplies the timed samples. TypeScript's JS compiler supplies the trace.
    await runCompiler(["node", resolve("node_modules/typescript/bin/tsc"), "-p", "twentyFourQueries.json", "--generateTrace", traceDir])
    await Bun.write(join(traceDir, "consumer.ts"), workloads.twentyFourQueries.join("\n") + "\n")
  }
} finally {
  await rm(benchDir, { recursive: true, force: true })
}
