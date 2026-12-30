import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import * as SqlClient from "effect/sql/SqlClient"
import * as Sq from "effect-qb/sqlite"
import { driverConformance, DriverCheckError } from "effect-qb/testing"

const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.runPromise(effect.pipe(
    Effect.provideService(SqlClient.SafeIntegers, true),
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))

const fixtures = Effect.flatMap(SqlClient.SqlClient, sql =>
  sql.unsafe("select name from sqlite_master where name glob 'qb_driver_*'"))

test("an independent driver releases stream resources and a suite can be reused", () =>
  run(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const buffered = Sq.Executor.driver(({ sql: text, params }) => sql.unsafe(text, [...params]))
    let acquired = 0
    let released = 0
    const db = Sq.Executor.make({ driver: Sq.Executor.driver({
      execute: buffered.execute,
      stream: query => Stream.unwrap(Effect.gen(function*() {
        yield* Effect.acquireRelease(Effect.sync(() => ++acquired), () => Effect.sync(() => ++released))
        return buffered.stream(query)
      }))
    }) })
    const suite = driverConformance(db, {
      released: Effect.sync(() => acquired > 0 && acquired === released),
      transaction: body => sql.withTransaction(body)
    })
    for (let i = 0; i < 2; ++i) {
      const passed = yield* suite
      expect(passed).toContain("release")
      expect(passed).toContain("rollback")
      expect(passed).toHaveLength(10)
      expect(yield* fixtures).toEqual([])
    }
    expect(acquired).toBe(8)
    expect(released).toBe(acquired)
  })))

test("the contract detects unsafe integers, missing metadata, leaks and transactions that commit on failure", () =>
  run(Effect.gen(function*() {
    const db = Sq.Executor.make()
    const cases = {
      roundTrip: driverConformance(db).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
      affectedRows: driverConformance(db, { affectedRows: true }),
      release: driverConformance(db, { released: Effect.succeed(false) }),
      rollback: driverConformance(db, { transaction: body => body })
    }
    for (const [name, suite] of Object.entries(cases)) {
      const failure = yield* Effect.flip(suite)
      expect(failure).toBeInstanceOf(DriverCheckError)
      expect(name).toBe(failure.check)
      expect(yield* fixtures).toEqual([])
    }
  })))

test("the contract catches stale prepared bindings, missing rows and discarded unique errors", () =>
  run(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    for (const fault of ["prepared", "stream", "uniqueViolation"] as const) {
      const driver = Sq.Executor.driver(({ sql: text, params }) => {
        if (fault === "prepared" && text.includes(" where ")) return Effect.succeed([])
        const result = sql.unsafe<Sq.Executor.FlatRow>(text, [...params])
        return fault === "uniqueViolation" ? result.pipe(Effect.catch(() => Effect.succeed([]))) : result
      })
      const db = Sq.Executor.make({
        driver: fault === "stream" ? { ...driver, stream: query => query.params.length ? driver.stream(query) : Stream.empty } : driver
      })
      const failure = yield* Effect.flip(driverConformance(db))
      expect(failure.check).toBe(fault)
      expect(yield* fixtures).toEqual([])
    }
  })))

test("stalled driver setup and cleanup have bounded failure paths", async () => {
  for (const check of ["create", "drop"] as const) {
    const driver = Sq.Executor.driver(({ sql }) =>
      sql.startsWith(check) ? Effect.never : Effect.succeed([]))
    const result = await Effect.runPromiseExit(driverConformance(Sq.Executor.make({ driver }), { timeout: 30 }))
    if (result._tag === "Success") throw new Error("Expected a timeout")
    const errors = result.cause.reasons.flatMap(reason => reason._tag === "Fail" ? [reason.error.check] : [])
    expect(errors).toEqual(check === "create" ? ["create"] : ["roundTrip", "drop"])
  }
}, 1500)

test("cleanup runs when the CREATE acknowledgement is lost", () =>
  run(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const driver = Sq.Executor.driver(({ sql: text, params }) => {
      const result = sql.unsafe<Sq.Executor.FlatRow>(text, [...params])
      return text.startsWith("create") ? Effect.andThen(result, Effect.never) : result
    })
    const failure = yield* Effect.flip(driverConformance(Sq.Executor.make({ driver }), { timeout: 50 }))
    expect(failure.check).toBe("create")
    expect(yield* fixtures).toEqual([])
  })))
