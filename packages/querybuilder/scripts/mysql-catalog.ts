import { deepStrictEqual } from "node:assert"
import { join } from "node:path"
import * as data from "../src/mysql/errors/catalog-data.ts"
import { expandInnodb, expandRows, type Row } from "../src/mysql/errors/catalog-row.ts"

// Keep the original literal tuples for declaration emit. Adjacent symbols
// share long prefixes, and each tag suffix can be recovered from its symbol.
const pack = (rows: Readonly<Record<string, Row>>) => {
  let previous = ""
  const lines = Object.entries(rows).map(([symbol, [code, , message, sqlState]]) => {
    let prefix = 0
    while (prefix < symbol.length && previous[prefix] === symbol[prefix]) prefix++
    previous = symbol
    const fields = [prefix, symbol.slice(prefix), code, message]
    if (sqlState !== undefined) fields.push(sqlState)
    return fields.join("\t")
  }).join("\n")
  deepStrictEqual(Object.entries(expandRows(lines)), Object.entries(rows))
  return JSON.stringify(lines)
}

// Source maps encode positive line deltas with a zero sign bit and five
// payload bits per base64 digit. Each packed group maps to its declaration.
const lineDelta = (lines: number) => {
  let remaining = lines * 2
  let result = ""
  do {
    const digit = remaining & 31
    remaining >>>= 5
    result += "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[digit | (remaining ? 32 : 0)]
  } while (remaining)
  return result
}

export const compactMysqlCatalog = async (dist: string) => {
  const dir = join(dist, "mysql", "errors")
  const write = async (name: string, decoder: string, groups: Record<string, string>) => {
    const file = name + "-data.js"
    const source = `../../../src/mysql/errors/${name}-data.ts`
    const original = (await Bun.file(join(dir, source)).text()).split(/\r?\n/)
    const output = [`import { ${decoder} } from "./catalog-row.js";`]
    const mappings = ["AAAA"]
    let previous = 0
    for (const [group, packed] of Object.entries(groups)) {
      const declaration = `export const ${group} = `
      const line = original.findIndex(text => text.startsWith(declaration))
      if (line <= previous) throw new Error(`Missing or out-of-order ${group} declaration in ${source}`)
      mappings.push(`AA${lineDelta(line - previous)}A`)
      previous = line
      output.push(`${declaration}/*#__PURE__*/ ${decoder}(${packed});`)
    }
    output.push(`//# sourceMappingURL=${file}.map`)
    await Bun.write(join(dir, file), output.join("\n") + "\n")
    await Bun.write(join(dir, file + ".map"), JSON.stringify({
      version: 3, file, sources: [source], names: [], mappings: mappings.join(";")
    }))
  }

  await write("client", "expandRows", { client: pack(data.client), global: pack(data.global) })
  await write("server", "expandRows", { server: pack(data.server) })
  await write("log", "expandRows", { log: pack(data.log) })

  // Store both numbers explicitly. The IDs and log codes have different gaps.
  const pairs = Object.entries(data.innodb).map(([symbol, code]) =>
    [Number(symbol.slice("ER_IB_MSG_".length)), code] as const
  )
  deepStrictEqual(Object.entries(expandInnodb(pairs)), Object.entries(data.innodb))
  await write("innodb", "expandInnodb", { innodb: JSON.stringify(pairs) })
}
