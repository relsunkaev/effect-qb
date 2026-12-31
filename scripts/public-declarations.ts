import { $ } from "bun"
import { join, resolve } from "node:path"

// Let the compiler follow type imports, re-exports and inferred signatures.
// Runtime-only modules (including CLI commands) don't need declarations.
export const keepPublicDeclarations = async (tsrs: string) => {
  const manifest = await Bun.file("package.json").json() as {
    exports: Record<string, { types?: string }>
  }
  const roots = Object.values(manifest.exports).flatMap(entry => entry.types ? [resolve(entry.types)] : [])
  const files = await $`${tsrs} --ignoreConfig --module NodeNext --types node --listFilesOnly ${roots}`.text()
  const reachable = new Set(files.trim().split(/\r?\n/).map(file => resolve(file)))
  if (!roots.length || roots.some(file => !reachable.has(file))) {
    throw new Error("Could not resolve every public declaration")
  }
  for (const path of new Bun.Glob("**/*.d.ts").scanSync({ cwd: "dist" })) {
    const file = join("dist", path)
    if (!reachable.has(resolve(file))) await Bun.file(file).delete()
  }
}
