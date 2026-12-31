import { keepPublicDeclarations } from "../../../scripts/public-declarations.ts"
import { compactMysqlCatalog } from "./mysql-catalog.ts"
import { emitDialectDeclarations } from "./dialect-declarations.ts"
import { mkdir, rm, stat } from "node:fs/promises"
import { join } from "node:path"

const cwd = process.cwd()
const distDir = join(cwd, "dist")

const main = async () => {
  await rm(distDir, { recursive: true, force: true })
  await mkdir(distDir, { recursive: true })

  const tsrs = join(cwd, "..", "..", "node_modules", ".bin", "tsrs")
  const proc = Bun.spawn([
    tsrs,
    // Keep declaration output deterministic across builds.
    "--singleThreaded",
    "-p",
    "tsconfig.build.json"
  ], {
    cwd,
    stdout: "inherit",
    stderr: "inherit"
  })

  const exitCode = await proc.exited
  if (exitCode !== 0) {
    process.exit(exitCode)
  }

  const distStat = await stat(distDir)
  if (!distStat.isDirectory()) {
    throw new Error("build did not produce a dist directory")
  }
  await compactMysqlCatalog(distDir)
  await emitDialectDeclarations(distDir)
  await keepPublicDeclarations(tsrs)
}

await main()
