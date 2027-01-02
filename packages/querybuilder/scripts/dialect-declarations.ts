import { dirname, join, relative } from "node:path"
import { pathToFileURL } from "node:url"

// These exports need local aliases because they cannot be variable names
// in a strict-mode module. All other functions are declared directly.
const reserved = new Set([
  "arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "eval", "export", "extends", "false", "finally", "for", "function",
  "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "package",
  "private", "protected", "public", "return", "static", "super", "switch", "this", "throw", "true",
  "try", "typeof", "var", "void", "while", "with", "yield"
])

/**
 * A consumer writing `export const f = Pg.Query.distinctOn` needs a public
 * name for the callable itself. Otherwise declaration emit expands its
 * signature, including private symbols and sometimes a whole query plan.
 *
 * Keep the emitted declarations as the source of every signature. The
 * public declarations only name them, without rebuilding overloads from
 * Parameters/ReturnType or adding wrappers to the JavaScript bundle.
 */
export const emitDialectDeclarations = async (dist: string) => {
  const emit = async (entry: string, exports: Record<string, unknown>) => {
    const source = join(dist, entry)
    const target = join(dist, "public", entry.replace(/\.js$/, ".d.ts"))
    const specifier = JSON.stringify(relative(dirname(target), source).replaceAll("\\", "/"))
    const original = await Bun.file(source.replace(/\.js$/, ".d.ts")).text()
    // Follow only the emitted namespace re-exports. Other exports
    // (including classes, type aliases and unique symbols) pass through.
    const modules = new Map<string, string>()
    for (const match of original.matchAll(/^export\s+\*\s+as\s+(\w+)\s+from\s+["']([^"']+)["']/gm)) {
      modules.set(match[1]!, match[2]!)
    }
    const lines = [
      `import type * as Api from ${specifier};`,
      `export * from ${specifier};`,
      "type Fn<T> = T;"
    ]
    const nameFunction = (path: string[], members: string[] = []) => {
      const name = path.map(part => part[0]!.toUpperCase() + part.slice(1)).join("") + "Fn"
      const body = members.length ? ` ${members.join(" ")} ` : ""
      lines.push(`export interface ${name} extends Fn<typeof Api.${path.join(".")}> {${body}}`)
      return name
    }

    const declarations: string[] = []
    for (const [key, value] of Object.entries(exports)) {
      const child = modules.get(key)
      if (child) {
        await emit(join(dirname(entry), child), value as Record<string, unknown>)
        lines.push(`export * as ${key} from "${child}";`)
      } else if (Object.prototype.toString.call(value) === "[object Module]") {
        // Treating a namespace as a plain object would drop type-only exports.
        throw new Error(`Cannot resolve namespace ${key} in ${entry}`)
      } else if (typeof value === "function") {
        // Constructors have a public instance type under the same name.
        if (/^[A-Z]/.test(key)) continue
        // A callable can also expose another helper, e.g. Column.unique.options.
        const attached = Object.entries(value)
          .filter(([, member]) => typeof member === "function")
          .map(([name]) => `readonly ${name}: ${nameFunction([key, name])};`)
        const name = nameFunction([key], attached)
        if (reserved.has(key)) {
          lines.push(`declare const _${key}: ${name};`, `export { _${key} as ${key} };`)
        } else {
          declarations.push(`${key}: ${name}`)
        }
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        // Plain objects such as Pg.Type contain individual constructors.
        // Preserve readonly modifiers, non-function members and symbol keys.
        const members = Object.entries(value).filter(([, item]) => typeof item === "function")
        if (!members.length) continue
        const fields = members.map(([field]) => `${field}: ${nameFunction([key, field])}`)
        lines.push(
          `type _${key} = typeof Api.${key};`,
          `interface _${key}Fns { ${fields.join("; ")} }`,
          `export declare const ${key}: { [K in keyof _${key}]: K extends keyof _${key}Fns ? _${key}Fns[K] : _${key}[K] };`
        )
      }
    }
    if (declarations.length) lines.push(`export declare const\n  ${declarations.join(",\n  ")};`)
    await Bun.write(target, lines.join("\n") + "\n")
  }

  for (const entry of [
    "standard/type-constructors.js", "postgres/type-constructors.js", "mysql/type-constructors.js", "sqlite/type-constructors.js",
    "postgres.js", "mysql.js", "sqlite.js", "postgres/trigram.js", "postgres/citext.js",
    "postgres/vector.js", "postgres/full-text.js", "postgres/postgis.js", "postgres/ltree.js", "postgres/hstore.js",
    "postgres/copy.js", "aggregate.js", "relations.js", "lint.js", "testing.js"
  ]) {
    await emit(entry, await import(pathToFileURL(join(dist, entry)).href))
  }
}
