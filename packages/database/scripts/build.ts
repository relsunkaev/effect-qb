import { keepPublicDeclarations } from "../../../scripts/public-declarations.ts"
import { $ } from "bun"
import { chmod, rm } from "node:fs/promises"
import { join } from "node:path"

const tsrs = join(import.meta.dir, "..", "..", "..", "node_modules", ".bin", "tsrs")

await rm("dist", { recursive: true, force: true })
await $`${tsrs} --singleThreaded -p tsconfig.build.json`
await keepPublicDeclarations(tsrs)
await chmod("dist/cli.js", 0o755)
