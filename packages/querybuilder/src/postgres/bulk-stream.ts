import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Pull from "effect/Pull"
import * as Sink from "effect/Sink"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import {
  awaitFetches, CursorScope, failedPullCursor, gateBatchPulls, inProducerTransaction, interruptFetches, withProducerScope
} from "../internal/execution/postgres-stream.js"
import type { CheckInputRow } from "../internal/field-input.js"
import type { IntegerInRange } from "../internal/literal-number.js"
import type * as Table from "../internal/table.js"
import {
  parameterLimit, writeRows, type BulkColumnConstraint, type BulkInsertError, type InsertManyOptions,
  type InsertRow, type ParameterLimit, type RowBudget, type TargetTable, type ValidatedRow
} from "./bulk-insert.js"
import type { SinkRow } from "./bulk-validation.js"
import { normalizePostgresDriverError, type PostgresDriverError } from "./errors/index.js"
import { withNormalizedTransaction } from "./transaction.js"

type Transaction = "all" | "batch"

export interface InsertSinkOptions extends InsertManyOptions {
  /** Rows to pull before writing. A batch may require multiple SQL statements. Defaults to 1,000. */
  readonly batchSize?: number
  /** One transaction for the entire stream (default), or one per batch. Nested transactions are savepoints. */
  readonly transaction?: Transaction
}

export interface BulkBatchError<Mode extends Transaction = Transaction> {
  readonly _tag: "BulkBatchError"
  readonly transaction: Mode
  /** Earlier batches with confirmed commits. Savepoints do not count.
   * This says nothing about a failed COMMIT's outcome. */
  readonly previouslyCommittedBatches: Mode extends "all" ? 0 : number
  /** Zero-based batch and first input row. The exact failing row is available on encoding errors. */
  readonly batchIndex: number
  readonly rowIndex: number
  readonly rowCount: number
  readonly cause: BulkInsertError | PostgresDriverError
}

export interface BulkConfigurationError {
  readonly _tag: "BulkConfigurationError"
  readonly option: "batchSize" | "transaction"
  readonly value: unknown
}

export type InsertSinkError<Mode extends Transaction = Transaction> =
  BulkConfigurationError | BulkInsertError | BulkBatchError<Mode> | PostgresDriverError

type ModeOf<O> = O extends InsertSinkOptions
  ? "transaction" extends keyof O
    ? Exclude<O["transaction"], undefined> | (undefined extends O["transaction"] ? "all" : never)
    : "all"
  : "all"

// Read each option branch separately. A missing field in one branch must
// not hide a bad literal or pair another branch's limit with the wrong policy.
type NumericOption<O, Key> = O extends unknown ? Key extends keyof O ? Extract<O[Key], number> : never : never
type CheckedLimit<O> = O extends { readonly maxParameters: infer N extends number; readonly checkRowWidth: true } ? N : never
type SinkBudget<T extends TargetTable, Input, O> = [CheckedLimit<O>] extends [never]
  ? unknown : RowBudget<T, Input, CheckedLimit<O>>
type SinkChecks<T extends TargetTable, O extends InsertSinkOptions, Keys = keyof InsertSinkOptions> =
  BulkColumnConstraint<O, Keys> & SinkBudget<T, InsertRow<T>, O> & {
    readonly maxParameters?: ParameterLimit<NumericOption<O, "maxParameters">>
    readonly batchSize?: IntegerInRange<NumericOption<O, "batchSize">, 1, 9007199254740991> extends true ? unknown : never
  }

type Validation = { readonly validated?: boolean }
type SinkInput<T extends TargetTable, O> = true extends (O extends unknown
  ? "validated" extends keyof O ? O["validated"] : false : never)
  ? ValidatedRow<T, SinkRow<T>> : SinkRow<T>

// Rollback shares the wire with buffered reads. Release it on every failure,
// preserving upstream errors through SQL error normalization (also on 4.0).
const sinkTransaction = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  body.pipe(
    Effect.onError(() => interruptFetches),
    Effect.mapError(cause => ({ _tag: "StreamFailure" as const, cause })),
    withNormalizedTransaction,
    Effect.mapError(error => error._tag === "StreamFailure" ? error.cause : error)
  )

const beforeWrite = /*#__PURE__*/ Effect.mapError(awaitFetches, error => normalizePostgresDriverError(error))

/** Write batches in order. Set validated to require the output of validateRows(table). */
export function insertSink<T extends TargetTable>(
  table: T, options?: undefined
): Sink.Sink<void, SinkRow<T>, never, InsertSinkError<"all">, SqlClient.SqlClient>
export function insertSink<T extends TargetTable, const O extends (InsertSinkOptions & Validation) | undefined = InsertSinkOptions>(
  table: T, options: O & (SinkChecks<T, NonNullable<O>, keyof InsertSinkOptions | "validated"> | undefined)
): Sink.Sink<void, SinkInput<T, O>, never, InsertSinkError<ModeOf<O>>, SqlClient.SqlClient>
export function insertSink<T extends TargetTable>(
  table: T, options: InsertSinkOptions & Validation = {}
): Sink.Sink<void, SinkRow<T>, never, InsertSinkError, SqlClient.SqlClient> {
  const { batchSize = 1_000, transaction = "all", validated } = options
  const limit = parameterLimit(options)
  if (typeof limit !== "number") return Sink.fail(limit)
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    return Sink.fail({ _tag: "BulkConfigurationError", option: "batchSize", value: batchSize } as const)
  }
  if (transaction !== "all" && transaction !== "batch") {
    return Sink.fail({ _tag: "BulkConfigurationError", option: "transaction", value: transaction } as const)
  }
  return Sink.fromTransform<SinkRow<T>, void, InsertSinkError, SqlClient.SqlClient>((upstream, stream) =>
    Effect.scopedWith(scope => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      // Install the gate before starting the savepoint. Its lifetime ends
      // after rollback or release, before any following sink runs.
      const tx = yield* Effect.serviceOption(sql.transactionService)
      const nested = transaction === "batch" && Option.isSome(tx)
      const input = upstream.pipe(
        Pull.catchDone(() => Effect.void),
        Effect.catchCause(cause => Effect.flatMap(failedPullCursor(cause), error =>
          error ? Effect.fail(normalizePostgresDriverError(error)) : Effect.failCause(cause)))
      )
      const makeGate = (tx: SqlClient.TransactionConnection.Service) => gateBatchPulls(tx[0], stream, scope, input)
      let gate = Option.isSome(tx) ? yield* makeGate(tx.value) : undefined
      let chunk: readonly SinkRow<T>[] = []
      let position = 0
      let rowIndex = 0
      let batchIndex = 0
      let done = false
      const next = Effect.gen(function*() {
        const batch: SinkRow<T>[] = []
        while (batch.length < batchSize) {
          if (position === chunk.length) {
            const rows = yield* (gate?.pull ?? input)
            if (!rows) {
              done = true
              break
            }
            chunk = rows
            position = 0
          }
          batch.push(chunk[position++]!)
        }
        if (gate) yield* gate.settle(done)
        // A filter may drop every row while another page is already in flight.
        if (!batch.length) return yield* beforeWrite
        const write = writeRows(table, batch, limit, rowIndex, { beforeWrite, validated })
        yield* Effect.mapError(transaction === "batch" && !nested ? withNormalizedTransaction(write) : write,
          (cause): BulkBatchError => ({
            _tag: "BulkBatchError", batchIndex, rowIndex, rowCount: batch.length, cause, transaction,
            previouslyCommittedBatches: transaction === "batch" && !nested ? batchIndex : 0
          }))
        rowIndex += batch.length
        batchIndex++
      })
      const step = nested ? sinkTransaction(next) : next
      const consume = Effect.scopedWith(sink => Effect.gen(function*() {
        // Lazy sources start inside the transaction opened by this sink.
        // Install its gate before the first pull can fork any producers.
        if (!gate && transaction === "all") {
          const owned = yield* Effect.serviceOption(sql.transactionService)
          if (Option.isSome(owned)) {
            gate = yield* makeGate(owned.value)
            yield* gate.enter
          }
        }
        const run = Effect.provideService(step, CursorScope, sink)
        while (!done) yield* run
        return [undefined] as const
      }))
      const task = transaction === "all" ? sinkTransaction(consume) : consume
      return yield* gate
        ? inProducerTransaction(Effect.andThen(gate.enter, task), normalizePostgresDriverError)
        : task
    })))
}

/** Infer the source row before checking its keys, including every member of a union. */
export type InsertStream<T extends TargetTable, O extends InsertSinkOptions | undefined = InsertSinkOptions> = <Input extends SinkRow<T>, E, R>(
  source: Stream.Stream<Input, E, R> & BulkColumnConstraint<Input, keyof SinkRow<T>>
    & NoInfer<CheckInputRow<T[typeof Table.TypeId]["fields"], Input>>
    & NoInfer<SinkBudget<T, Input, O>>
) => Effect.Effect<void, E | InsertSinkError<ModeOf<O>>, R | SqlClient.SqlClient>

/** Establish producer ownership before starting a buffered or concurrent stream. */
export function insertStream<T extends TargetTable>(table: T, options?: undefined): InsertStream<T, undefined>
export function insertStream<T extends TargetTable, const O extends InsertSinkOptions | undefined = InsertSinkOptions>(
  table: T, options: O & (SinkChecks<T, NonNullable<O>> | undefined)
): InsertStream<T, O>
export function insertStream<T extends TargetTable>(table: T, options?: InsertSinkOptions) {
  return <E, R>(source: Stream.Stream<SinkRow<T>, E, R>) =>
    withProducerScope(Stream.run(source, insertSink(table, options)), normalizePostgresDriverError)
}
