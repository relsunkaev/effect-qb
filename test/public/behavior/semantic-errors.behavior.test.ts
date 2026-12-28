import { expect, test } from "bun:test"
import * as SqlError from "effect/sql/SqlError"
import * as Pg from "#postgres"
import * as Mysql from "#mysql"
import * as Sqlite from "#sqlite"
import * as Errors from "effect-qb/errors"

const pg = Pg.Errors.normalizePostgresDriverError
const mysql = Mysql.Errors.normalizeMysqlDriverError
const sqlite = Sqlite.Errors.normalizeSqliteDriverError

test("constraint predicates distinguish unique, foreign key and ambiguous failures", () => {
  for (const error of [
    pg({ code: "23505" }), mysql({ errno: 1062 }), mysql({ code: "ER_DUP_ENTRY_WITH_KEY_NAME" }),
    sqlite({ code: "SQLITE_CONSTRAINT_UNIQUE" }), sqlite({ errno: 1555 }), sqlite({ errno: 2579 })
  ]) {
    expect(Errors.isUniqueViolation(error)).toBe(true)
    expect(Errors.isForeignKeyViolation(error)).toBe(false)
  }
  for (const error of [
    pg({ code: "23503" }), mysql({ errno: 1451 }), mysql({ code: "ER_NO_REFERENCED_ROW_2" }),
    sqlite({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }), sqlite({ errno: 787 })
  ]) {
    expect(Errors.isUniqueViolation(error)).toBe(false)
    expect(Errors.isForeignKeyViolation(error)).toBe(true)
  }
  for (const error of [
    pg({ code: "23000" }), mysql({ sqlState: "23000" }), mysql({ code: "ER_DUP_KEYNAME" }),
    mysql({ code: "ER_DUP_ENTRY", errno: 1452 }), mysql({ code: "1451", errno: 1062 }),
    sqlite({ errno: 19, message: "UNIQUE constraint failed" }), sqlite({ code: "SQLITE_CONSTRAINT_CHECK" }),
    sqlite({ code: "SQLITE_CONSTRAINT_FOREIGNKEY", errno: 2067 }), sqlite({ code: "SQLITE_CONSTRAINT_UNIQUE", errno: 5 })
  ]) {
    expect(Errors.isUniqueViolation(error)).toBe(false)
    expect(Errors.isForeignKeyViolation(error)).toBe(false)
  }
})

test("catalog lookups keep the symbol while semantic guards reject contradictory metadata", () => {
  const duplicate = mysql({ code: "ER_DUP_ENTRY", errno: 1213 })
  const busy = sqlite({ code: "SQLITE_BUSY", errno: 6 })
  expect(Mysql.Errors.hasNumber(duplicate, "1062")).toBe(true)
  expect(Sqlite.Errors.hasNumber(busy, "5")).toBe(true)
  for (const error of [
    duplicate, busy, mysql({ code: "ER_LOCK_DEADLOCK", errno: "1062" }),
    sqlite({ code: "SQLITE_LOCKED", errno: 517 }), mysql({ code: "CR_SERVER_LOST", errno: 1062 }),
    sqlite({ code: "SQLITE_CANTOPEN", errno: "19" })
  ]) {
    expect(Errors.isUniqueViolation(error)).toBe(false)
    expect(Errors.isTransactionConflict(error)).toBe(false)
    expect(Errors.isConnectionFailure(error)).toBe(false)
  }
  expect(Errors.isUniqueViolation(mysql({ code: "ER_DUP_ENTRY", errno: "1062" }))).toBe(true)
  expect(Errors.isLockContention(sqlite({ code: "SQLITE_BUSY_SNAPSHOT", errno: "5" }))).toBe(true)
})

test("SQLite prefers a compatible extended result in either field and retains the original", () => {
  for (const raw of [
    { code: "SQLITE_CONSTRAINT", errno: 2067 }, { code: "19", errno: "2067" },
    { code: "SQLITE_CONSTRAINT_UNIQUE", errno: 19 }, { code: "ERR_SQLITE_ERROR", errno: 2067 }
  ]) {
    const error = sqlite(raw)
    expect(Errors.isUniqueViolation(error)).toBe(true)
    expect(error).toMatchObject({ symbol: "SQLITE_CONSTRAINT_UNIQUE", number: "2067", raw })
  }
  expect(sqlite({ code: "SQLITE_BUSY", errno: 517 })).toMatchObject({ symbol: "SQLITE_BUSY_SNAPSHOT" })
})

test("transaction conflicts distinguish serialization, deadlocks and lock contention", () => {
  const serialization = pg({ code: "40001" })
  expect(Errors.isSerializationFailure(serialization)).toBe(true)
  expect(Errors.isTransactionConflict(serialization)).toBe(true)
  expect(Errors.isDeadlock(serialization)).toBe(false)
  for (const error of [pg({ code: "40P01" }), mysql({ errno: 1213, sqlState: "40001" })]) {
    expect(Errors.isTransactionConflict(error)).toBe(true)
    expect(Errors.isDeadlock(error)).toBe(true)
    expect(Errors.isSerializationFailure(error)).toBe(false)
  }
  for (const error of [
    pg({ code: "55P03" }), mysql({ errno: 1205 }), mysql({ code: "ER_LOCK_NOWAIT" }),
    sqlite({ code: "SQLITE_BUSY" }), sqlite({ errno: 517 }), sqlite({ errno: 773 }),
    sqlite({ code: "SQLITE_LOCKED" }), sqlite({ errno: 262 }), sqlite({ errno: 518 })
  ]) {
    expect(Errors.isTransactionConflict(error)).toBe(true)
    expect(Errors.isLockContention(error)).toBe(true)
    expect(Errors.isDeadlock(error)).toBe(false)
    expect(Errors.isSerializationFailure(error)).toBe(false)
  }
  for (const error of [mysql({ sqlState: "40001" }), mysql({ code: "40001" }), pg({ code: "40003" })]) {
    expect(Errors.isTransactionConflict(error)).toBe(false)
  }
})

test("connection failures use known transport codes or a structured SQL connection reason", () => {
  const failure = new SqlError.SqlError({ reason: new SqlError.ConnectionError({ cause: new Error("closed") }) })
  for (const error of [
    pg({ code: "08006" }), mysql({ code: "CR_SERVER_LOST" }), sqlite({ code: "SQLITE_CANTOPEN" }),
    pg({ code: "ECONNREFUSED" }), mysql({ code: "ECONNRESET" }), pg(failure), mysql(failure), sqlite(failure)
  ]) {
    expect(Errors.isConnectionFailure(error)).toBe(true)
    expect(Errors.isTransactionConflict(error)).toBe(false)
  }
  for (const error of [pg({ code: "28P01" }), mysql({ fatal: true }), sqlite({ code: "SQLITE_IOERR" })]) {
    expect(Errors.isConnectionFailure(error)).toBe(false)
  }
})

test("connection failures cover the PostgreSQL connection class, including uncertain commits", () => {
  for (const code of ["08000", "08001", "08003", "08004", "08006", "08007", "08P01"]) {
    const error = pg({ code })
    expect(Errors.isConnectionFailure(error)).toBe(true)
    expect(Errors.isTransactionConflict(error)).toBe(false)
    expect(Errors.isConnectionFailure(mysql({ code }))).toBe(false)
  }
})

test("connection failures survive the different ways drivers report DNS and socket errors", () => {
  for (const code of [
    "EPIPE", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ECONNABORTED", "EHOSTDOWN", "ENETDOWN",
    "ENETRESET", "ENOTCONN", "EADDRNOTAVAIL", "ESHUTDOWN"
  ]) {
    const cause = Object.assign(new Error("transport error"), { code })
    const wrapped = new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause }) })
    for (const error of [pg(cause), mysql(cause), pg(wrapped), mysql(wrapped)]) {
      expect(Errors.isConnectionFailure(error)).toBe(true)
      expect(Errors.isTransactionConflict(error)).toBe(false)
    }
    expect(Errors.isConnectionFailure(cause)).toBe(false)
    expect(Errors.isConnectionFailure(sqlite(cause))).toBe(false)
  }
  expect(pg({ code: "EPIPE" })).toMatchObject({ _tag: "@postgres/unknown/sqlstate", code: "EPIPE" })
  for (const code of ["CR_UNKNOWN_HOST", "CR_SOCKET_CREATE_ERROR", "ER_IPSOCK_ERROR", "ER_NET_READ_ERROR_FROM_PIPE"]) {
    expect(Errors.isConnectionFailure(mysql({ code }))).toBe(true)
  }
  for (const error of [
    pg({ code: "ZZZZZ" }), pg({ code: "57014" }), mysql({ code: "ER_QUERY_INTERRUPTED" }),
    mysql({ code: "ER_QUERY_TIMEOUT" }), mysql({ code: "ER_LOCK_WAIT_TIMEOUT" }),
    { _tag: "@postgres/unknown/sqlstate", code: "EPIPE" }
  ]) {
    expect(Errors.isConnectionFailure(error)).toBe(false)
  }
})

test("application errors, raw drivers and copied lookalikes cannot masquerade as normalized errors", () => {
  const cyclic: { _tag: string, cause?: unknown } = { _tag: "Cycle" }
  cyclic.cause = cyclic
  for (const error of [
    null, undefined, "23505", { code: "23505" }, { symbol: "ER_DUP_ENTRY" }, { _tag: "UserError", code: "40001" },
    { ...pg({ code: "23505" }) }, { ...mysql({ errno: 1213 }) }, { ...sqlite({ errno: 787 }) },
    { _tag: "@mysql/unknown/code", code: "ECONNRESET" }, pg(cyclic), mysql(cyclic), sqlite(cyclic)
  ]) {
    expect(Errors.isUniqueViolation(error)).toBe(false)
    expect(Errors.isForeignKeyViolation(error)).toBe(false)
    expect(Errors.isTransactionConflict(error)).toBe(false)
    expect(Errors.isConnectionFailure(error)).toBe(false)
  }
})
