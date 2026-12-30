import { build } from "esbuild"
import { join, resolve } from "node:path"
import { gzipSync } from "node:zlib"

interface BundleFixture {
  readonly name: string
  readonly entry: string
  readonly member: string
  readonly call?: string
  readonly args?: string
  readonly forbidden: readonly string[]
  readonly required?: readonly string[]
  readonly maxBytes: number
}

const constructionOnly = ["/dialect-renderers/", "/errors/", "pgsql-ast-parser"]
const postgresExtensions = ["vector", "full-text", "postgis", "ltree", "hstore", "trigram", "citext"]
const optionalModules = ["/dist/selection.js", "/dist/errors.js", "/json-schema-diagnostics.js",
  "/dist/lint.js", "/dist/testing.js", "/dist/relations.js", "/postgres/copy.js",
  "/dist/aggregate.js", "/postgres/bulk.js", "/function/collections.js", "/function/ordered-set.js"]
const fixtures: readonly BundleFixture[] = [
  { name: "driver conformance", maxBytes: 75000, entry: "./testing", member: "driverConformance",
    args: "globalThis.executor", forbidden: constructionOnly, required: ["/dist/errors.js"] },
  { name: "relation predicate", maxBytes: 60000, entry: "./relations", member: "exists",
    args: "globalThis.relation", forbidden: constructionOnly },
  { name: "lint", maxBytes: 24000, entry: "./lint", member: "check",
    args: "globalThis.plan", forbidden: [...constructionOnly, "/row-decoder.js"] },
  { name: "postgres copy", maxBytes: 15000, entry: "./postgres/copy", member: "into",
    args: "globalThis.table, globalThis.options", forbidden: [...constructionOnly, "/row-decoder.js"] },
  { name: "postgres citext", maxBytes: 27000, entry: "./postgres/citext", member: "eq",
    args: '"one", "ONE"', forbidden: constructionOnly },
  { name: "vector distance", maxBytes: 35000, entry: "./postgres/vector", member: "cosineDistance",
    args: "globalThis.embedding, [1, 0]", forbidden: constructionOnly },
  { name: "full-text search", maxBytes: 35000, entry: "./postgres/full-text", member: "webSearchQuery",
    args: '"english", "cats"', forbidden: constructionOnly },
  { name: "PostGIS distance", maxBytes: 35000, entry: "./postgres/postgis", member: "geography", call: "distance",
    args: "globalThis.origin, globalThis.destination", forbidden: constructionOnly },
  { name: "ltree descendants", maxBytes: 35000, entry: "./postgres/ltree", member: "descendantOf",
    args: 'globalThis.path, "Books"', forbidden: constructionOnly },
  { name: "hstore lookup", maxBytes: 35000, entry: "./postgres/hstore", member: "get",
    args: 'globalThis.tags, "title"', forbidden: constructionOnly },
  { name: "aggregate filter", maxBytes: 9000, entry: "./aggregate", member: "filter",
    args: "globalThis.predicate", forbidden: [...constructionOnly, "/row-decoder.js", "/projection-model.js"],
    required: ["/dist/aggregate.js"] },
  { name: "postgres bulk sink", maxBytes: 195000, entry: "./postgres/bulk", member: "insertSink",
    args: "globalThis.table", forbidden: ["pgsql-ast-parser", "/mysql/errors/", "/sqlite/errors/"],
    required: ["/postgres/bulk.js"] },
  { name: "postgres collection", maxBytes: 14000, entry: "./postgres/aggregate", member: "arrayAgg",
    args: "globalThis.column", forbidden: [...constructionOnly, "/row-decoder.js", "/postgres/bulk.js"],
    required: ["/function/collections.js"] },
  { name: "optional selection", maxBytes: 8000, entry: "./selection", member: "optional",
    args: "globalThis.id, globalThis.fields", forbidden: [...constructionOnly, "/row-decoder.js", "/projection-model.js"] },
  { name: "error guards", maxBytes: 5000, entry: "./errors", member: "isTransactionConflict",
    args: "globalThis.failure", forbidden: [...constructionOnly, "/query/", "/execution/transaction.js"] },
  { name: "schema diagnostics", maxBytes: 9000, entry: "./postgres/json-schema", member: "deriveStrict",
    args: "globalThis.codec", forbidden: [...constructionOnly, "/query/", "/row-decoder.js"],
    required: ["/json-schema-diagnostics.js"] },
  { name: "automatic check", maxBytes: 25000, entry: "./postgres", member: "Column", call: "checkJsonSchema",
    forbidden: [...constructionOnly, "/postgres/internal/dsl.js"] },
  { name: "column", maxBytes: 25000, entry: ".", member: "Column", call: "text", forbidden: constructionOnly },
  { name: "query", maxBytes: 115000, entry: ".", member: "Query", call: "select", args: "{}", forbidden: constructionOnly },
  { name: "standalone select", maxBytes: 55000, entry: "./query", member: "select", args: "{}",
    forbidden: [...constructionOnly, "/query/analysis.js", "/row-decoder.js", "/projection-model.js", "/runtime/schema.js"] },
  { name: "inspection", maxBytes: 20000, entry: "./inspection", member: "analyze", args: "globalThis.plan", forbidden: constructionOnly },
  { name: "projection", maxBytes: 45000, entry: ".", member: "Projection", call: "compile", args: "globalThis.plan", forbidden: constructionOnly },
  { name: "statement", maxBytes: 10000, entry: "./statement", member: "make", args: "globalThis.params, globalThis.build", forbidden: constructionOnly },
  { name: "trigram", maxBytes: 35000, entry: "./postgres/trigram", member: "similarity", args: '"abc", "abd"', forbidden: constructionOnly },
  { name: "sqlite renderer", maxBytes: 130000, entry: "./sqlite", member: "Renderer", call: "make", forbidden: ["/errors/", "pgsql-ast-parser"] },
  { name: "mysql renderer", maxBytes: 130000, entry: "./mysql", member: "Renderer", call: "make", forbidden: ["/errors/", "pgsql-ast-parser"] },
  { name: "postgres renderer", maxBytes: 130000, entry: "./postgres", member: "Renderer", call: "make", forbidden: ["/errors/", "pgsql-ast-parser"] },
  { name: "postgres compiler", maxBytes: 130000, entry: "./postgres", member: "Compiler", call: "compile", args: "globalThis.plan", forbidden: ["/errors/", "pgsql-ast-parser"] },
  { name: "postgres executor", maxBytes: 195000, entry: "./postgres", member: "Executor", call: "make", forbidden: ["pgsql-ast-parser"] },
  { name: "sqlite executor", maxBytes: 180000, entry: "./sqlite", member: "Executor", call: "make", forbidden: ["pgsql-ast-parser", "/mysql/errors/", "/postgres/errors/"] },
  { name: "mysql executor", maxBytes: 1000000, entry: "./mysql", member: "Executor", call: "make", forbidden: ["pgsql-ast-parser"], required: ["/mysql/errors/catalog.js"] },
  { name: "postgres schema parsing", maxBytes: 400000, entry: "./postgres", member: "SchemaExpression", call: "parseExpression", args: '"1 + 2"', forbidden: [], required: ["pgsql-ast-parser"] }
]

/** Inspect emitted contributions and check extension isolation before tree shaking. */
export const verifyRuntimeBundles = async (packageDir: string) => {
  const { exports } = await Bun.file(join(packageDir, "package.json")).json() as {
    exports: Record<string, { import?: string }>
  }
  const measurements: Array<{ name: string; bytes: number; gzipBytes: number }> = []
  for (const fixture of fixtures) {
    const target = exports[fixture.entry]?.import
    if (!target) throw new Error(`Missing package export ${fixture.entry}`)
    const entry = join(packageDir, target)
    const callee = fixture.call ? `${fixture.member}.${fixture.call}` : fixture.member
    const result = await build({
      stdin: {
        contents: `import { ${fixture.member} } from ${JSON.stringify(entry)}; console.log(${callee}(${fixture.args ?? ""}));`,
        resolveDir: packageDir
      },
      bundle: true,
      platform: "browser",
      format: "esm",
      minify: true,
      external: ["effect/*"],
      write: false,
      metafile: true
    })
    // Node loads static imports even if a bundler can remove them.
    const inputs = Object.keys(result.metafile.inputs).map(path => path.replaceAll("\\", "/"))
    for (const name of postgresExtensions) {
      const loaded = inputs.some(path => path.endsWith(`/dist/postgres/${name}.js`))
      if (loaded !== (fixture.entry === `./postgres/${name}`)) {
        throw new Error(`${fixture.name} ${loaded ? "also loaded" : "did not load"} ${name}`)
      }
    }
    const contributing = Object.values(result.metafile.outputs).flatMap((output) =>
      Object.entries(output.inputs).filter(([, input]) => input.bytesInOutput > 0).map(([path]) => path.replaceAll("\\", "/"))
    )
    const forbidden = [...fixture.forbidden, ...optionalModules.filter(part =>
      !fixture.required?.includes(part) && !entry.endsWith(part))]
    const unexpected = contributing.filter((path) => forbidden.some((part) => path.includes(part)))
    if (unexpected.length > 0) {
      throw new Error(`${fixture.name} includes unused runtime dependencies:\n${unexpected.join("\n")}`)
    }
    for (const required of fixture.required ?? []) {
      if (!contributing.some((path) => path.includes(required))) {
        throw new Error(`${fixture.name} lost required dependency: ${required}`)
      }
    }
    const output = result.outputFiles[0]
    if (output === undefined || output.contents.length === 0) throw new Error(`${fixture.name} produced no bundle`)
    // A prebundled input can hide its dependency names from the metafile.
    // Generous budgets catch that regression without pinning exact output bytes.
    if (output.contents.length > fixture.maxBytes) {
      throw new Error(`${fixture.name} exceeds its runtime bundle budget: ${output.contents.length} > ${fixture.maxBytes}`)
    }
    measurements.push({ name: fixture.name, bytes: output.contents.length, gzipBytes: gzipSync(output.contents).length })
  }
  return measurements
}

// effect-db publishes separate, already bundled Node entry points. Check the
// actual files consumers load, allowing 30–50% over the measured build sizes.
const databaseBudgets = {
  ".": 14000,
  "effectdb": 400000,
  "./postgres/catalog": 65000,
  "./postgres/migrate": 48000,
  "./postgres/pull": 200000,
  "./postgres/push": 220000
}

export const verifyDatabaseBundles = async (packageDir: string) => {
  const { exports, bin } = await Bun.file(join(packageDir, "package.json")).json() as {
    exports: Record<string, { import?: string }>
    bin: { effectdb?: string }
  }
  const measurements: Array<{ name: string; bytes: number }> = []
  for (const [name, maximum] of Object.entries(databaseBudgets)) {
    const target = name === "effectdb" ? bin.effectdb : exports[name]?.import
    if (!target) throw new Error(`Missing effect-db entry: ${name}`)
    const file = Bun.file(join(packageDir, target))
    if (!await file.exists() || !file.size) throw new Error(`Missing effect-db bundle: ${target}`)
    // The pull generator emits module names as source, never as imports of the CLI itself.
    const source = (await file.text()).replace(/^#![^\n]*/, "")
    const imports = new Bun.Transpiler({ loader: "js" }).scanImports(source)
    for (const extension of postgresExtensions) {
      if (imports.some(entry => entry.path === `effect-qb/postgres/${extension}`)) {
        throw new Error(`effect-db ${target} loads the optional ${extension} module`)
      }
    }
    if (file.size > maximum) {
      throw new Error(`effect-db ${target} exceeds its runtime bundle budget: ${file.size} > ${maximum}`)
    }
    measurements.push({ name, bytes: file.size })
  }
  return measurements
}

if (import.meta.main) {
  console.log(await verifyRuntimeBundles(resolve("packages/querybuilder")))
  console.log(await verifyDatabaseBundles(resolve("packages/database")))
}
