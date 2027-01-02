/** Opt-in, runner-independent checks for driver authors. Use a disposable database. */
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { isUniqueViolation } from "./errors.js"
import type { Executor } from "./internal/execution/contract.js"
import { bigIntStringSchema, localDateStringSchema } from "./internal/runtime/value.js"
import * as Column from "./standard/column.js"
import * as Query from "./standard/query.js"
import * as Table from "./standard/table.js"
import * as Statement from "./statement.js"

export type Check = "create" | "insert" | "affectedRows" | "roundTrip" | "prepared" |
  "stream" | "interrupt" | "release" | "uniqueViolation" | "rollback" | "drop"

export class DriverCheckError extends Data.TaggedError("DriverCheckError")<{
  readonly check: Check
  readonly cause: unknown
}> {
  override get message() { return `Driver check failed (${this.check})` }
}

export interface Options<R, Tx = R, Probe = never> {
  /** Time limit per check, including setup and cleanup. Defaults to 10 seconds. */
  readonly timeout?: Duration.Input
  /** Require accurate mutation counts. Row-only drivers can leave this disabled. */
  readonly affectedRows?: boolean
  /** Supply the transaction implementation used with this executor to verify rollback. */
  readonly transaction?: (body: Effect.Effect<never, unknown, R>) => Effect.Effect<never, unknown, Tx>
  /** Optional direct observation of cursor or connection ownership after interruption. */
  readonly released?: Effect.Effect<boolean, unknown, Probe>
}

type Database<R> = Executor<"postgres" | "mysql" | "sqlite", unknown, R, unknown, unknown>

const check = <A, E, R>(name: Check, effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, cause => new DriverCheckError({ check: name, cause }))

const expect = (actual: unknown, expected: unknown) =>
  Equal.equals(actual, expected) ? Effect.void : Effect.fail({ expected, actual })

/**
 * Exercise a real executor and return the names of the checks that ran.
 * Creates a fresh table per execution and drops it even on failure or interruption.
 * Run outside an ambient transaction so the deliberate duplicate cannot abort it.
 */
export const driverConformance = <R, Tx = R, Probe = never>(
  db: Database<R>,
  options: Options<R, Tx, Probe> = {}
): Effect.Effect<readonly Check[], DriverCheckError, R | Tx | Probe> => Effect.suspend(() => {
  const items = Table.make(`qb_driver_${crypto.randomUUID().replaceAll("-", "")}`, {
    id: Column.int().pipe(Column.primaryKey),
    label: Column.text().pipe(Column.nullable),
    data: Column.json(Schema.Struct({ quantity: Schema.NumberFromString })),
    wide: Column.bigint(),
    day: Column.date()
  })
  const wide = "9007199254740993"
  const day = "2024-02-29"
  Schema.asserts(bigIntStringSchema(), wide)
  Schema.asserts(localDateStringSchema(), day)
  const first = {
    id: 1, label: "O'Brien ? $1 ✓", data: { quantity: 8 },
    wide, day
  }
  const second = { ...first, id: 2, label: null, data: { quantity: 0 } }
  const rows = [first, second]
  const read = Query.select({
    id: items.id, label: items.label, data: items.data, wide: items.wide, day: items.day
  }).pipe(Query.from(items), Query.orderBy(items.id))
  const lookup = Statement.make({ id: items.id }, ({ id }) => read.pipe(Query.where(Query.eq(items.id, id))))
  const timeout = options.timeout ?? "10 seconds"
  const passed: Check[] = []
  const run = <A, E, C>(name: Check, effect: Effect.Effect<A, E, C>) =>
    check(name, Effect.timeout(effect, timeout)).pipe(Effect.map(value => {
      passed.push(name)
      return value
    }))

  const exercise = Effect.gen(function*() {
    yield* run("create", db.execute(Query.createTable(items)))
    const result = yield* run("insert", Effect.gen(function*() {
      yield* db.execute(Query.insert(items, first))
      return yield* db.executeResult(Query.insert(items, second))
    }))
    if (options.affectedRows) yield* run("affectedRows", expect(result.affectedRows, 1))
    yield* run("roundTrip", Effect.gen(function*() {
      yield* expect(yield* db.execute(read), rows)
      const raw = Query.select({ stored: items.data.quantity }).pipe(Query.from(items), Query.orderBy(items.id))
      yield* expect(yield* db.execute(raw), [{ stored: "8" }, { stored: "0" }])
    }))
    yield* run("prepared", Effect.gen(function*() {
      const prepared = db.prepare(lookup)
      const one = prepared.execute({ id: 1 })
      const two = prepared.execute({ id: 2 })
      yield* expect(yield* two, [second])
      yield* expect(yield* one, [first])
      yield* expect(yield* Stream.runCollect(prepared.stream({ id: 2 })), [second])
    }))
    yield* run("stream", Effect.gen(function*() {
      yield* expect(yield* Stream.runCollect(db.stream(read)), rows)
      yield* expect(yield* Stream.runCollect(db.stream(read).pipe(Stream.take(1))), [first])
    }))
    // Interrupt a live consumer at a known point, without racing a timer or assuming a chunk size.
    yield* run("interrupt", Effect.gen(function*() {
      const started = yield* Deferred.make<void>()
      const consume = db.stream(read).pipe(
        Stream.runForEach(() => Effect.andThen(Deferred.succeed(started, undefined), Effect.never)),
        Effect.andThen(Effect.fail("Stream ended before its first row"))
      )
      yield* Effect.raceFirst(consume, Deferred.await(started))
      if (!options.released) yield* expect(yield* db.execute(read), rows)
    }))
    if (options.released) {
      const released = options.released
      yield* run("release", Effect.gen(function*() {
        yield* expect(yield* released, true)
        yield* expect(yield* db.execute(read), rows)
      }))
    }
    yield* run("uniqueViolation", Effect.gen(function*() {
      const duplicate = yield* Effect.result(db.execute(Query.insert(items, first)))
      if (Result.isSuccess(duplicate)) return yield* Effect.fail("Duplicate primary key accepted")
      if (!isUniqueViolation(duplicate.failure)) return yield* Effect.fail(duplicate.failure)
    }))
    if (options.transaction) {
      const transaction = options.transaction
      yield* run("rollback", Effect.gen(function*() {
        const marker = Symbol("rollback")
        const third = { ...first, id: 3 }
        const attempt = yield* Effect.result(transaction(Effect.gen(function*() {
          yield* db.execute(Query.insert(items, third))
          yield* expect(yield* db.execute(read), [...rows, third])
          return yield* Effect.fail(marker)
        })))
        if (Result.isSuccess(attempt)) return yield* Effect.fail("Transaction swallowed the failure")
        if (attempt.failure !== marker) return yield* Effect.fail(attempt.failure)
        yield* expect(yield* db.execute(read), rows)
      }))
    }
  })

  // CREATE may have taken effect even if the driver never returned its acknowledgement.
  const drop = db.execute(Query.dropTable(items, { ifExists: true }))
  return exercise.pipe(
    Effect.onExit(() => Effect.asVoid(run("drop", Effect.interruptible(drop)))),
    Effect.as(passed)
  )
})
