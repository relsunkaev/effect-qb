import { expect, test } from "bun:test"
import { Errors } from "#mysql"

test("MySQL symbols and numbers reference the same descriptors with complete tags", () => {
  // Iterate a common structural view instead of specializing the test matcher for every symbol.
  type Row = { symbol: string; number: string; category: string; tag: string }
  const descriptors = Object.values<Row>(Errors.mysqlErrorCatalogBySymbol)
  expect(descriptors).toHaveLength(5732)
  for (const descriptor of descriptors) {
    const { symbol, number, category, tag } = descriptor
    const expected = symbol.startsWith("CR_") ? "client" : symbol.startsWith("EE_") ? "global" : "server"
    const suffix = symbol.replace(/^(CR|EE|ER)_/, "").toLowerCase().replaceAll("_", "-")
    expect(category).toBe(expected)
    expect(tag).toBe(`@mysql/${expected}/${suffix}`)
    expect(Errors.findMysqlErrorDescriptorsByNumberLoose(number)?.some(match => Object.is(match, descriptor))).toBe(true)
  }
})

test("MySQL preserves default, missing and explicitly documented SQL states", () => {
  expect(Errors.mysqlErrorCatalogBySymbol.ER_YES.sqlState).toBe("HY000")
  expect(Errors.mysqlErrorCatalogBySymbol.ER_DUP_ENTRY.sqlState).toBe("23000")
  expect(Errors.mysqlErrorCatalogBySymbol.WARN_DATA_TRUNCATED.sqlState).toBe("01000")
  expect(Errors.mysqlErrorCatalogBySymbol.CR_ALREADY_CONNECTED.sqlState).toBeUndefined()
  expect(Errors.mysqlErrorCatalogBySymbol.EE_BADCLOSE.sqlState).toBeUndefined()
})
