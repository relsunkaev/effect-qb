import { expect, test } from "bun:test"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import * as Mysql from "#mysql"
import * as Pg from "#postgres"
import * as Sqlite from "#sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const failure = (code: string) =>
  new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause: { code } }) })

type Step = "begin" | "setup" | "savepoint" | "release" | "commit" | "rollback" | "rollbackSavepoint"

// Use Effect's actual savepoint, finalizer and Cause handling. Only the wire
// operations are controlled, so independent failures can be triggered together.
const client = (failures: Partial<Record<Step, SqlError.SqlError>> = {}) => {
  const transactionService = SqlClient.TransactionConnection(0)
  const step = (name: Step) => () => {
    const error = failures[name]
    return error === undefined ? Effect.void : Effect.fail(error)
  }
  const withTransaction = SqlClient.makeWithTransaction({
    transactionService,
    spanAttributes: [],
    acquireConnection: () => Effect.succeed(unsafeAny({})),
    begin: step("begin"),
    savepoint: step("savepoint"),
    releaseSavepoint: step("release"),
    commit: step("commit"),
    onCommitFailure: step("rollback"),
    rollback: step("rollback"),
    rollbackSavepoint: step("rollbackSavepoint")
  })
  return Effect.provideService(SqlClient.SqlClient, unsafeAny({
    transactionService, withTransaction, unsafe: step("setup")
  }))
}

const reasons = <A, E>(effect: Effect.Effect<A, E>) => {
  const exit = Effect.runSyncExit(effect)
  if (!Exit.isFailure(exit)) throw new Error("Expected a failed transaction")
  return exit.cause.reasons
}

const pg = Pg.Executor.withNormalizedTransaction
const serializable = pg({ isolationLevel: "serializable" })

test("each dialect normalizes BEGIN, body and COMMIT failures without changing withTransaction", () => {
  const raw = failure("23505")
  const setup = { begin: raw }
  expect(reasons(Pg.Executor.withTransaction(Effect.void).pipe(client(setup)))[0]).toMatchObject({ _tag: "Fail", error: raw })
  expect(reasons(Effect.void.pipe(pg, client(setup)))[0]).toMatchObject({ _tag: "Fail", error: { code: "23505" } })
  expect(reasons(Effect.fail(raw).pipe(pg, client()))[0]).toMatchObject({ _tag: "Fail", error: { code: "23505" } })
  expect(reasons(Effect.void.pipe(pg, client({ commit: raw })))[0]).toMatchObject({ _tag: "Fail", error: { code: "23505" } })
  const mysql = Mysql.Executor.withNormalizedTransaction
  const sqlite = Sqlite.Executor.withNormalizedTransaction
  const duplicate = failure("ER_DUP_ENTRY")
  const locked = failure("SQLITE_LOCKED")
  for (const step of ["begin", "commit"] as const) {
    expect(reasons(Effect.void.pipe(mysql, client({ [step]: duplicate })))[0])
      .toMatchObject({ _tag: "Fail", error: { symbol: "ER_DUP_ENTRY" } })
    expect(reasons(Effect.void.pipe(sqlite, client({ [step]: locked })))[0])
      .toMatchObject({ _tag: "Fail", error: { symbol: "SQLITE_LOCKED" } })
  }
  expect(reasons(Effect.fail(duplicate).pipe(mysql, client()))[0]).toMatchObject({ _tag: "Fail", error: { symbol: "ER_DUP_ENTRY" } })
  expect(reasons(Effect.fail(locked).pipe(sqlite, client()))[0]).toMatchObject({ _tag: "Fail", error: { symbol: "SQLITE_LOCKED" } })
})

test("isolation setup, savepoint and release failures normalize at the same boundary", () => {
  const raw = failure("40001")
  const expected = { _tag: "Fail", error: { code: "40001" } }
  expect(reasons(Effect.void.pipe(serializable, client({ setup: raw })))[0]).toMatchObject(expected)
  for (const step of ["savepoint", "release"] as const) {
    expect(reasons(Effect.void.pipe(pg, pg, client({ [step]: raw })))[0]).toMatchObject(expected)
  }
  expect(reasons(Effect.void.pipe(serializable, pg, client()))[0]).toMatchObject({
    _tag: "Fail", error: { _tag: "TransactionIsolationError", reason: "nested-transaction" }
  })
  expect(reasons(pg(Effect.void, unsafeAny({ isolationLevel: "unknown" })).pipe(client()))[0]).toMatchObject({
    _tag: "Fail", error: { _tag: "TransactionIsolationError", reason: "invalid-isolation-level" }
  })
})

test("rollback preserves user errors, annotated SQL failures and nested failures", () => {
  const rollback = failure("08006")
  const user = { _tag: "UserError", code: "23505" } as const
  for (const step of ["rollback", "rollbackSavepoint"] as const) {
    const body = Effect.fail(user).pipe(pg)
    const result = reasons((step === "rollback" ? body : body.pipe(pg)).pipe(client({ [step]: rollback })))
    expect(result).toHaveLength(2)
    expect(result[0]?._tag === "Fail" && result[0].error).toBe(user)
    expect(result[1]).toMatchObject({ _tag: "Fail", error: { code: "08006" } })
  }
  const Request = Context.Service<string>("request")
  const body = Cause.annotate(Cause.fail(failure("40001")), Context.make(Request, "first"))
  const result = reasons(Effect.failCause(body).pipe(pg, client({ rollback })))
  expect(result).toHaveLength(2)
  expect(result[0]).toMatchObject({ _tag: "Fail", error: { code: "40001" } })
  expect(Context.getOrUndefined(Cause.reasonAnnotations(result[0]!), Request)).toBe("first")
  expect(result[1]).toMatchObject({ _tag: "Fail", error: { code: "08006" } })
})

test("commit and cleanup failures both survive, without retrying the body", () => {
  let runs = 0
  const result = reasons(Effect.sync(() => ++runs).pipe(
    pg, client({ commit: failure("40001"), rollback: failure("08006") })
  ))
  expect(runs).toBe(1)
  expect(result).toHaveLength(2)
  expect(result[0]).toMatchObject({ _tag: "Fail", error: { code: "40001" } })
  expect(result[1]).toMatchObject({ _tag: "Fail", error: { code: "08006" } })
})

test("program defects and interrupts keep their channel even when rollback fails", () => {
  const rollback = failure("08006")
  for (const defect of [new Error("bug"), failure("23505")]) {
    const result = reasons(Effect.die(defect).pipe(pg, client({ rollback })))
    expect(result).toHaveLength(2)
    expect(result[0]?._tag === "Die" && result[0].defect).toBe(defect)
    expect(result[1]).toMatchObject({ _tag: "Fail", error: { code: "08006" } })
  }
  const interrupted = reasons(Effect.interrupt.pipe(pg, client({ rollback })))
  expect(interrupted).toHaveLength(2)
  expect(interrupted[0]?._tag).toBe("Interrupt")
  expect(interrupted[1]).toMatchObject({ _tag: "Fail", error: { code: "08006" } })
})

test("external cancellation does not hide a failed rollback", async () => {
  const exit = await Effect.runPromise(Effect.gen(function*() {
    const started = yield* Deferred.make<void>()
    const fiber = yield* Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Effect.never), pg, client({ rollback: failure("08006") }), Effect.forkChild
    )
    yield* Deferred.await(started)
    yield* Fiber.interrupt(fiber)
    return yield* Fiber.await(fiber)
  }))
  if (!Exit.isFailure(exit)) throw new Error("Expected an interrupted transaction")
  expect(exit.cause.reasons.some(Cause.isInterruptReason)).toBe(true)
  expect(exit.cause.reasons.filter(Cause.isFailReason)).toMatchObject([{ error: { code: "08006" } }])
})

test("repeated body errors keep their original channels and individual annotations", () => {
  const Label = Context.Service<string>("body-reason")
  const user = { _tag: "Rejected" } as const
  const first = Cause.makeFailReason(user).annotate(Context.make(Label, "first"))
  const defect = Cause.makeDieReason(user).annotate(Context.make(Label, "defect"))
  const second = Cause.makeFailReason(user).annotate(Context.make(Label, "second"))
  for (const body of [[first, defect, second], [defect, second, first]]) {
    for (const rollback of [false, true]) {
      const result = reasons(Effect.failCause(Cause.fromReasons(body)).pipe(
        pg, client(rollback ? { rollback: failure("08006") } : {})
      ))
      expect(result).toHaveLength(body.length + Number(rollback))
      for (const [index, expected] of body.entries()) {
        const actual = result[index]!
        expect(actual._tag).toBe(expected._tag)
        expect(Context.getOrUndefined(Cause.reasonAnnotations(actual), Label))
          .toBe(Context.getOrUndefined(Cause.reasonAnnotations(expected), Label))
        expect(Cause.isFailReason(actual) ? actual.error : Cause.isDieReason(actual) && actual.defect).toBe(user)
      }
      if (rollback) expect(result.at(-1)).toMatchObject({ _tag: "Fail", error: { code: "08006" } })
    }
  }
})

test("de-duplicating a preceding reason does not normalize a SQL-shaped program defect", () => {
  const user = Cause.makeFailReason({ _tag: "Rejected" })
  const raw = failure("23505")
  const defect = Cause.makeDieReason(raw)
  const body = Cause.fromReasons([user, user, defect, Cause.makeFailReason(raw)])
  const result = reasons(Effect.failCause(body).pipe(pg, client({ rollback: failure("08006") })))
  expect(result.map((reason) => reason._tag)).toEqual(["Fail", "Die", "Fail", "Fail"])
  expect(result[1]?._tag === "Die" && result[1].defect).toBe(raw)
  expect(result.filter(Cause.isFailReason).map((reason) => reason.error)).toMatchObject([
    { _tag: "Rejected" }, { code: "23505" }, { code: "08006" }
  ])
})
