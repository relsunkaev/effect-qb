import { expect, test } from "bun:test"
import * as Mysql from "#mysql"
import * as Postgres from "#postgres"
import * as Sqlite from "#sqlite"

test("database error catalogs ignore properties inherited from Object.prototype", () => {
  for (const code of ["constructor", "toString", "__proto__"]) {
    expect(Postgres.Errors.isPostgresSqlStateCode(code)).toBe(false)
    expect(Mysql.Errors.isMysqlErrorSymbol(code)).toBe(false)
    expect(Mysql.Errors.isMysqlErrorNumber(code)).toBe(false)
    expect(Mysql.Errors.findMysqlErrorDescriptorsByNumberLoose(code)).toBeUndefined()
    expect(Sqlite.Errors.isSqliteErrorSymbol(code)).toBe(false)
    expect(Sqlite.Errors.isSqliteErrorNumber(code)).toBe(false)
    expect(Postgres.Errors.normalizePostgresDriverError({ code })._tag).toBe("@postgres/unknown/driver")
    expect(Mysql.Errors.normalizeMysqlDriverError({ code })._tag).toBe("@mysql/unknown/code")
    expect(Sqlite.Errors.normalizeSqliteDriverError({ code })._tag).toBe("@sqlite/unknown/code")
  }
})

test("number guards use the normalized catalog entry when it conflicts with the raw errno", () => {
  const mysql = Mysql.Errors.normalizeMysqlDriverError({ code: "ER_DUP_ENTRY", errno: 1213 })
  const sqlite = Sqlite.Errors.normalizeSqliteDriverError({ code: "SQLITE_BUSY", errno: 6 })
  expect(Mysql.Errors.hasNumber(mysql, "1062")).toBe(true)
  expect(Mysql.Errors.hasNumber(mysql, "1213")).toBe(false)
  expect(Sqlite.Errors.hasNumber(sqlite, "5")).toBe(true)
  expect(Sqlite.Errors.hasNumber(sqlite, "6")).toBe(false)
  expect(Mysql.Errors.hasNumber({ errno: 1213 }, "1213")).toBe(true)
  expect(Sqlite.Errors.hasNumber({ errno: "6" }, "6")).toBe(true)
  expect(Mysql.Errors.hasSymbol({ symbol: "ER_LOCK_DEADLOCK" }, "ER_LOCK_DEADLOCK")).toBe(true)
  expect(Sqlite.Errors.hasSymbol({ symbol: "SQLITE_BUSY" }, "SQLITE_BUSY")).toBe(true)
  expect(Mysql.Errors.hasNumber(null, "1213")).toBe(false)
  expect(Sqlite.Errors.hasSymbol("SQLITE_BUSY", "SQLITE_BUSY")).toBe(false)
})
