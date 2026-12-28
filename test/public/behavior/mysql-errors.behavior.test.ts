import { describe, expect, test } from "bun:test"
import * as SqlClient from "effect/sql/SqlClient"
import * as Result from "effect/Result"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"

import * as Mysql from "#mysql"
import { unsafeAny } from "../../helpers/unsafe.ts"
import * as StdRoot from "#standard"

describe("mysql errors", () => {
  test("known errors omit missing optional fields and preserve false values", () => {
    const error = Mysql.Errors.normalizeMysqlDriverError({ code: "ER_DUP_ENTRY", fatal: false })
    expect(error).toMatchObject({ _tag: "@mysql/server/dup-entry", fatal: false })
    expect("errno" in error).toBe(false)
    expect("query" in error).toBe(false)
  })

  test("catalog descriptors expose official MySQL metadata", () => {
    const descriptor = Mysql.Errors.getMysqlErrorDescriptor("ER_DUP_ENTRY")

    expect(descriptor.symbol).toBe("ER_DUP_ENTRY")
    expect(descriptor.number).toBe("1062")
    expect(descriptor.category).toBe("server")
    expect(descriptor.sqlState).toBe("23000")
    expect(descriptor.tag).toBe("@mysql/server/dup-entry")
  })

  test("catalog type guards reject unknown well-shaped mysql codes", () => {
    expect(Mysql.Errors.isMysqlErrorSymbol("ER_DUP_ENTRY")).toBe(true)
    expect(Mysql.Errors.isMysqlErrorSymbol("ER_NOT_A_REAL_SYMBOL")).toBe(false)
    expect(Mysql.Errors.isMysqlErrorNumber("1062")).toBe(true)
    expect(Mysql.Errors.isMysqlErrorNumber("MY-015144")).toBe(true)
    expect(Mysql.Errors.isMysqlErrorNumber("999999999")).toBe(false)
  })

  test("query-requirement mapping marks write-required mysql sqlstate classes explicitly", () => {
    const writeRequirements = Mysql.Errors.requirements_of_mysql_error(
      Mysql.Errors.normalizeMysqlDriverError({
        code: "ER_DUP_ENTRY",
        errno: 1062,
        sqlState: "23000",
        sqlMessage: "Duplicate entry 'alice@example.com' for key 'users.email'"
      })
    )

    const readRequirements = Mysql.Errors.requirements_of_mysql_error(
      Mysql.Errors.normalizeMysqlDriverError({
        code: "ER_PARSE_ERROR",
        errno: 1064,
        sqlState: "42000",
        sqlMessage: "You have an error in your SQL syntax"
      })
    )

    expect(writeRequirements).toEqual(["write"])
    expect(readRequirements).toEqual([])
  })

  test("fromDriver remaps write-required server failures behind query-requirements errors", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })

    const plan = StdRoot.Query.select({
      id: users.id,
      email: users.email
    }).pipe(
      StdRoot.Query.from(users)
    )

    const executor = Mysql.Executor.make({
      driver: Mysql.Executor.driver(() =>
        Effect.fail({
          code: "ER_DUP_ENTRY",
          errno: 1062,
          sqlState: "23000",
          sqlMessage: "Duplicate entry 'alice@example.com' for key 'users.email'",
          message: "Duplicate entry 'alice@example.com' for key 'users.email'",
          fatal: false
        }))
    })

    const result = Effect.runSync(Effect.result(executor.execute(plan)))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isSuccess(result)) {
      throw new Error("Expected MySQL failure")
    }
    const error = result.failure
    if (!("_tag" in error) || error._tag !== "@mysql/unknown/query-requirements") {
      throw new Error(`Expected @mysql/unknown/query-requirements, got ${String(error)}`)
    }
    expect(error.requiredCapabilities).toEqual(["write"])
    expect(error.actualCapabilities).toEqual(["read"])
    expect(error.cause._tag).toBe("@mysql/server/dup-entry")
    if (!("_tag" in error.cause) || error.cause._tag !== "@mysql/server/dup-entry") {
      throw new Error("Expected wrapped dup-entry")
    }
    expect(error.cause.symbol).toBe("ER_DUP_ENTRY")
    expect(error.cause.number).toBe("1062")
    expect(error.cause.sqlState).toBe("23000")
  })

  test("fromDriver preserves write-required failures for write plans", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })

    const plan = StdRoot.Query.insert(users, {
      id: "11111111-1111-4111-8111-111111111111",
      email: "alice@example.com"
    })

    const executor = Mysql.Executor.make({
      driver: Mysql.Executor.driver(() =>
        Effect.fail({
          code: "ER_DUP_ENTRY",
          errno: 1062,
          sqlState: "23000",
          sqlMessage: "Duplicate entry 'alice@example.com' for key 'users.email'",
          message: "Duplicate entry 'alice@example.com' for key 'users.email'",
          fatal: false
        }))
    })

    const result = Effect.runSync(Effect.result(executor.execute(plan)))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isSuccess(result)) {
      throw new Error("Expected MySQL failure")
    }
    const error = result.failure
    if (!("_tag" in error) || error._tag !== "@mysql/server/dup-entry") {
      throw new Error(`Expected @mysql/server/dup-entry, got ${String(error)}`)
    }
    expect(error.symbol).toBe("ER_DUP_ENTRY")
    expect(error.number).toBe("1062")
    expect(error.sqlState).toBe("23000")
  })

  test("fromDriver remaps write-required server failures on the stream path", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })

    const plan = StdRoot.Query.select({
      id: users.id,
      email: users.email
    }).pipe(
      StdRoot.Query.from(users)
    )

    const executor = Mysql.Executor.make({
      driver: Mysql.Executor.driver({
        execute: () => Effect.succeed([]),
        stream: () => Stream.fail({
          code: "ER_DUP_ENTRY",
          errno: 1062,
          sqlState: "23000",
          sqlMessage: "Duplicate entry 'alice@example.com' for key 'users.email'",
          message: "Duplicate entry 'alice@example.com' for key 'users.email'",
          fatal: false
        })
      })
    })

    const result = Effect.runSync(Effect.result(Stream.runCollect(executor.stream(plan))))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isSuccess(result)) {
      throw new Error("Expected MySQL stream failure")
    }
    const error = result.failure
    if (!("_tag" in error) || error._tag !== "@mysql/unknown/query-requirements") {
      throw new Error(`Expected @mysql/unknown/query-requirements, got ${String(error)}`)
    }
    expect(error.requiredCapabilities).toEqual(["write"])
    expect(error.actualCapabilities).toEqual(["read"])
    expect(error.cause._tag).toBe("@mysql/server/dup-entry")
  })

  test("fromDriver normalizes known client failures by number", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })

    const plan = StdRoot.Query.select({
      id: users.id
    }).pipe(
      StdRoot.Query.from(users)
    )

    const executor = Mysql.Executor.make({
      driver: Mysql.Executor.driver(() =>
        Effect.fail({
          errno: 2002,
          message: "Can't connect to local MySQL server through socket '/tmp/mysql.sock' (2)",
          fatal: true
        }))
    })

    const result = Effect.runSync(Effect.result(executor.execute(plan)))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isSuccess(result)) {
      throw new Error("Expected MySQL failure")
    }
    const error = result.failure
    if (!("_tag" in error) || error._tag !== "@mysql/client/connection-error") {
      throw new Error(`Expected @mysql/client/connection-error, got ${String(error)}`)
    }
    expect(error.symbol).toBe("CR_CONNECTION_ERROR")
    expect(error.number).toBe("2002")
    expect(error.fatal).toBe(true)
  })

  test("fromSqlClient normalizes allowed mysql failures through SqlClient", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })

    const plan = StdRoot.Query.select({
      id: users.id
    }).pipe(
      StdRoot.Query.from(users)
    )

    const executor = Mysql.Executor.make()
    const sql = {
      unsafe<Row extends object>() {
        return unsafeAny(Effect.fail({
          code: "ER_PARSE_ERROR",
          errno: 1064,
          sqlState: "42000",
          sqlMessage: "You have an error in your SQL syntax"
        }))
      }
    } as unknown as SqlClient.SqlClient

    const result = Effect.runSync(
      Effect.result(Effect.provideService(SqlClient.SqlClient)(executor.execute(plan), sql))
    )

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isSuccess(result)) {
      throw new Error("Expected MySQL failure")
    }
    const error = result.failure
    if (!("_tag" in error) || error._tag !== "@mysql/server/parse-error") {
      throw new Error(`Expected @mysql/server/parse-error, got ${String(error)}`)
    }
    expect(error.query?.sql).toBe("select `users`.`id` as `id` from `users`")
  })

  test("normalizes only decimal mysql numeric error fields", () => {
    const error = Mysql.Errors.normalizeMysqlDriverError({
      code: "ER_NOT_IN_OUR_CATALOG",
      errno: 999999,
      port: "0xCEA",
      sqlMessage: "future mysql error"
    })

    expect(error._tag).toBe("@mysql/unknown/code")
    if (error._tag !== "@mysql/unknown/code") {
      throw new Error("Expected unknown code")
    }
    expect(error.port).toBeUndefined()
  })

  test("fromSqlClient normalizes allowed mysql failures on the stream path", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })

    const plan = StdRoot.Query.select({
      id: users.id
    }).pipe(
      StdRoot.Query.from(users)
    )

    const executor = Mysql.Executor.make()
    const sql = {
      transactionService: SqlClient.TransactionConnection(0),
      reserve: Effect.succeed({
        executeStream: () => Stream.fail({
          code: "ER_PARSE_ERROR",
          errno: 1064,
          sqlState: "42000",
          sqlMessage: "You have an error in your SQL syntax"
        })
      })
    } as unknown as SqlClient.SqlClient

    const result = Effect.runSync(
      Effect.result(Effect.provideService(SqlClient.SqlClient)(Stream.runCollect(executor.stream(plan)), sql))
    )

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isSuccess(result)) {
      throw new Error("Expected MySQL stream failure")
    }
    const error = result.failure
    if (!("_tag" in error) || error._tag !== "@mysql/server/parse-error") {
      throw new Error(`Expected @mysql/server/parse-error, got ${String(error)}`)
    }
    expect(error.query?.sql).toBe("select `users`.`id` as `id` from `users`")
  })

  test("unknown but mysql-like catalog misses fall back to the unknown errno namespace", () => {
    const error = Mysql.Errors.normalizeMysqlDriverError({
      code: "ER_NOT_IN_OUR_CATALOG",
      errno: 999999,
      sqlMessage: "future mysql error"
    })

    expect(error._tag).toBe("@mysql/unknown/code")
    if (error._tag !== "@mysql/unknown/code") {
      throw new Error("Expected unknown code")
    }
    expect(error.code).toBe("ER_NOT_IN_OUR_CATALOG")
    expect(error.errno).toBe(999999)
  })

  test("unknown mysql codes with write-required sqlstate still map to query-requirements for read plans", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })

    const plan = StdRoot.Query.select({
      id: users.id
    }).pipe(
      StdRoot.Query.from(users)
    )

    const executor = Mysql.Executor.make({
      driver: Mysql.Executor.driver(() =>
        Effect.fail({
          code: "ER_FUTURE_WRITE_ERROR",
          errno: 999999,
          sqlState: "23000",
          sqlMessage: "future mysql write error"
        }))
    })

    const result = Effect.runSync(Effect.result(executor.execute(plan)))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isSuccess(result)) {
      throw new Error("Expected MySQL failure")
    }
    const error = result.failure
    if (!("_tag" in error) || error._tag !== "@mysql/unknown/query-requirements") {
      throw new Error(`Expected @mysql/unknown/query-requirements, got ${String(error)}`)
    }
    expect(error.requiredCapabilities).toEqual(["write"])
    expect(error.cause._tag).toBe("@mysql/unknown/code")
  })

  test("non-MySQL driver failures fall back to the unknown driver namespace", () => {
    const cause = new Error("socket closed")
    const error = Mysql.Errors.normalizeMysqlDriverError(cause)

    expect(error._tag).toBe("@mysql/unknown/driver")
    if (error._tag !== "@mysql/unknown/driver") {
      throw new Error("Expected unknown driver")
    }
    expect(error.cause).toBe(cause)
  })

  test("hasSymbol narrows normalized errors by official MySQL symbol", () => {
    const error = Mysql.Errors.normalizeMysqlDriverError({
      code: "ER_DUP_ENTRY",
      errno: 1062,
      sqlState: "23000",
      sqlMessage: "Duplicate entry 'alice@example.com' for key 'users.email'"
    })

    expect(Mysql.Errors.hasSymbol(error, "ER_DUP_ENTRY")).toBe(true)
    if (!Mysql.Errors.hasSymbol(error, "ER_DUP_ENTRY")) {
      throw new Error("Expected ER_DUP_ENTRY")
    }
    expect(error._tag).toBe("@mysql/server/dup-entry")
    expect(error.number).toBe("1062")
  })

  test("hasNumber narrows normalized errors by documented MySQL error number", () => {
    const error = Mysql.Errors.normalizeMysqlDriverError({
      code: "ER_DUP_ENTRY",
      errno: 1062,
      sqlState: "23000",
      sqlMessage: "Duplicate entry 'alice@example.com' for key 'users.email'"
    })

    expect(Mysql.Errors.hasNumber(error, "1062")).toBe(true)
    if (!Mysql.Errors.hasNumber(error, "1062")) {
      throw new Error("Expected number 1062")
    }
    expect(error.symbol).toBe("ER_DUP_ENTRY")
  })

  test("number lookups surface duplicate official MySQL entries when present", () => {
    const descriptors = Mysql.Errors.findMysqlErrorDescriptorsByNumber("MY-015144")

    expect(descriptors?.length).toBe(2)
    expect(descriptors?.map((descriptor) => descriptor.symbol)).toEqual([
      "ER_IB_MSG_FIL_STATE_MOVED_PREV",
      "ER_IB_MSG_FIL_STATE_MOVED_PREV_OR_HAS_DATADIR"
    ])
  })

  test("number lookup order and normalized constructor identity are stable", () => {
    const [first, second] = Mysql.Errors.findMysqlErrorDescriptorsByNumber("MY-011908")
    expect(first.symbol).toBe("ER_IB_MSG_83")
    expect(second.symbol).toBe("ER_IB_ERR_PAGE_DIRTY_AT_SHUTDOWN")
    expect(first).toBe(Mysql.Errors.getMysqlErrorDescriptor(first.symbol))

    const firstError = Mysql.Errors.normalizeMysqlDriverError({ code: first.symbol })
    const repeated = Mysql.Errors.normalizeMysqlDriverError({ code: first.symbol })
    const secondError = Mysql.Errors.normalizeMysqlDriverError({ code: second.symbol })
    expect(firstError).toBeInstanceOf(Error)
    expect(firstError.constructor).toBe(repeated.constructor)
    expect(firstError.constructor).not.toBe(secondError.constructor)
    expect(firstError.constructor.name).toBe(first.symbol)
  })
})
