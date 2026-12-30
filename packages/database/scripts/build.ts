import { $ } from "bun"
import { rm } from "node:fs/promises"
import { join } from "node:path"

const tsrs = join(import.meta.dir, "..", "..", "..", "node_modules", ".bin", "tsrs")

await rm("dist", { recursive: true, force: true })
await $`${tsrs} --singleThreaded -p tsconfig.build.json`
await $`${process.execPath} build src/cli.ts --outdir dist --target node --format esm --packages external --minify --sourcemap=linked`

// The package already includes src/. Avoid shipping a second copy inside the CLI map.
const cliMap = Bun.file("dist/cli.js.map")
const map = await cliMap.json()
delete map.sourcesContent
await Bun.write(cliMap, JSON.stringify(map))
