import { expect, test } from "bun:test"
import { deepStrictEqual } from "node:assert"
import * as source from "../../../packages/querybuilder/src/mysql/errors/catalog.js"
import * as published from "../../../packages/querybuilder/dist/mysql/errors/catalog.js"

test("packed MySQL catalogs preserve every descriptor, lookup order and shared identity", () => {
  for (const index of ["mysqlErrorCatalogBySymbol", "mysqlErrorCatalogByNumber"] as const) {
    deepStrictEqual(Object.entries(published[index]), Object.entries(source[index]))
  }
  type Row = { symbol: string; number: string }
  for (const row of Object.values<Row>(published.mysqlErrorCatalogBySymbol)) {
    const matches = published.findMysqlErrorDescriptorsByNumberLoose(row.number)
    expect(matches?.some(entry => Object.is(entry, row))).toBe(true)
  }
})
