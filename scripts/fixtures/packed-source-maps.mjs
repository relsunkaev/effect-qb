import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "effect-db"
import { Table } from "effect-qb"

const packageDir = name => dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`)))
const cli = join(packageDir("effect-db"), "dist", "cli.js")

for (const name of ["effect-qb", "effect-db"]) {
  const root = packageDir(name)
  const dist = join(root, "dist")
  for (const file of readdirSync(dist, { recursive: true })) {
    if (!file.endsWith(".js")) continue
    const path = join(dist, file)
    const code = readFileSync(path, "utf8").trimEnd()
    const link = `//# sourceMappingURL=${basename(file)}.map`
    assert.ok(code.endsWith(link), `Missing map link in ${path}`)
    const map = JSON.parse(readFileSync(`${path}.map`, "utf8"))
    assert.equal(map.version, 3, path)
    // Type-only modules emit just the map link.
    if (code !== link) assert.ok(map.mappings.length > 0, `Empty mappings in ${path}`)
    const sources = map.sources.map(source => {
      const original = resolve(dirname(path), map.sourceRoot ?? "", source)
      const local = relative(join(root, "src"), original)
      assert.ok(!local.startsWith("..") && readFileSync(original).length, `Unpacked source missing for ${path}`)
      return local.split(sep).join("/")
    })
    if (path === cli) {
      assert.ok(sources.includes("cli.ts") && sources.includes("commands.ts"), "CLI must bundle its commands")
      assert.equal(map.sourcesContent, undefined, "CLI should reuse the published sources")
    } else {
      assert.deepEqual(sources, [file.replace(/\.js$/, ".ts").split(sep).join("/")], path)
    }
  }
}

// Resolve actual stack frames from the installed packages under Node.
assert.throws(() => Table.make("empty", {}), { stack: /src[/\\]internal[/\\]table\.ts:\d+:/ })
assert.throws(() => defineConfig({ dialect: "invalid" }), { stack: /src[/\\]internal[/\\]postgres-config\.ts:\d+:/ })

writeFileSync("invalid.config.mjs", 'export default { dialect: "invalid" }')
const failure = spawnSync(process.execPath, [
  "--enable-source-maps", cli, "push", "--dry-run", "--config", "invalid.config.mjs"
], { encoding: "utf8" })
assert.equal(failure.status, 1, failure.stderr)
assert.match(failure.stderr, /src[/\\]internal[/\\]postgres-config\.ts:\d+:/)
