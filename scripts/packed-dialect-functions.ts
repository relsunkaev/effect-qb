import { join } from "node:path"
import { pathToFileURL } from "node:url"

// Use the installed JavaScript as the inventory. Test an unannotated assignment
// for each function, including namespaces, constructor maps and callable options.
// A single producer importing multiple dialects could accidentally provide names
// that a user importing just one dialect doesn't have.
const functionPaths = (value: unknown, path: string[] = []): string[][] => {
  if (value === null || Array.isArray(value) || (typeof value !== "object" && typeof value !== "function")) return []
  return [
    ...(typeof value === "function" ? [path] : []),
    ...Object.entries(value).flatMap(([name, member]) => functionPaths(member, [...path, name]))
  ]
}

export const writeDialectFixtures = async (dir: string) => {
  const pkg = join(dir, "node_modules", "effect-qb")
  const { exports } = await Bun.file(join(pkg, "package.json")).json()
  const fixtures: string[] = []
  for (const [path, entry] of Object.entries(exports as Record<string, { import: string }>)) {
    if (!["./aggregate", "./relations", "./lint", "./testing", "./type"].includes(path) && !/^\.\/(postgres|mysql|sqlite)(\/|$)/.test(path)) continue
    const api = await import(pathToFileURL(join(pkg, entry.import)).href)
    const name = path.replace("./", "dialect-").replaceAll("/", "-")
    const source = `import * as D from "effect-qb${path.slice(1)}"`
    const producer = [source]
    // Compare the consumer's inferred type to the original declaration
    // beside the JavaScript. Checking the public type against itself would
    // miss a signature that was already widened by the package build.
    const original = "./node_modules/effect-qb/" + entry.import.replace(/^\.\//, "")
    const consumer = [
      `import type * as D from "${original}"`,
      `import type * as Exported from "./dist/${name}.js"`,
      "type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false",
      "type Expect<T extends true> = T"
    ]
    const paths = functionPaths(api)
    if (!paths.length) throw new Error(`No packed functions found in ${path}`)
    for (const keys of paths) {
      const id = keys.length === 1 ? `raw_${keys[0]}` : keys.join("_")
      const value = `D.${keys.join(".")}`
      producer.push(`export const ${id} = ${value}`)
      consumer.push(`type ${id} = Expect<Equal<typeof Exported.${id}, typeof ${value}>>`)
    }
    await Bun.write(join(dir, `${name}.ts`), producer.join("\n"))
    await Bun.write(join(dir, `use-${name}.ts`), consumer.join("\n"))
    fixtures.push(name)
  }
  return fixtures
}
