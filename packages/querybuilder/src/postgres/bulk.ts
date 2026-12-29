import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Pull from "effect/Pull"
import * as Sink from "effect/Sink"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { toCompileError, type CompileError } from "../internal/compiler.js"
import {
  awaitFetches, CursorScope, failedPullCursor, gateBatchPulls, inProducerTransaction, interruptFetches, withProducerScope
} from "../internal/execution/postgres-stream.js"
import type * as Ast from "../internal/expression-ast.js"
import type { Unbound } from "../internal/parameter.js"
import type { ReturningSelection, ReturningShape } from "../internal/query/dsl-selection-types.js"
import type {
  ActionConstraint, ConflictDialect, ConflictRequired, InsertColumnIssue, UpdateValuesNonEmptyConstraint, ValidateConflictColumnInput
} from "../internal/query/dsl-source-types.js"
import type * as Plan from "../internal/query/plan.js"
import { assertInsertColumn, readMutationRow } from "../internal/query/mutations.js"
import type { UnsupportedFeatures } from "../internal/query/requirements.js"
import { visitQuery } from "../internal/query/visitor.js"
import { decodeRows, type RowDecodeError } from "../internal/row-decoder.js"
import type * as Scalar from "../internal/scalar.js"
import * as Table from "../internal/table.js"
import * as Query from "../standard/query.js"
import {
  parameterLimit, writeRows, type BulkColumnConstraint, type BulkInsertError, type BulkRows, type InsertManyOptions,
  type InsertRow, type TargetTable
} from "./bulk-insert.js"
import { normalizePostgresDriverError, type PostgresDriverError } from "./errors/index.js"
import { withNormalizedTransaction } from "./transaction.js"

export type { BulkInsertError, InsertManyOptions }

export interface InsertSinkOptions extends InsertManyOptions {
  /** Rows to pull before writing. A batch may require multiple SQL statements. Defaults to 1,000. */
  readonly batchSize?: number
  /** One transaction for the entire stream (default), or one per batch. Nested transactions are savepoints. */
  readonly transaction?: "all" | "batch"
}

export interface BulkBatchError {
  readonly _tag: "BulkBatchError"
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

export type InsertSinkError = BulkConfigurationError | BulkInsertError | BulkBatchError | PostgresDriverError

// A stream's input is structurally assignable, even with extra properties.
// Explicitly forbid generated fields, including identity-always columns.
type FieldNames<T extends TargetTable> = T extends unknown ? keyof T[typeof Table.TypeId]["fields"] : never
export type SinkRow<T extends TargetTable> = InsertRow<T> & {
  readonly [K in Exclude<FieldNames<T>, keyof Table.InsertOf<T>>]?: never
}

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

/** Write batches in order. Upstream failures skip the partial batch. */
export const insertSink = <T extends TargetTable>(
  table: T, options: InsertSinkOptions = {}
): Sink.Sink<void, SinkRow<T>, never, InsertSinkError, SqlClient.SqlClient> => {
  const { batchSize = 1_000, transaction = "all" } = options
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
        const write = writeRows(table, batch, limit, rowIndex, { beforeWrite })
        yield* Effect.mapError(transaction === "batch" && !nested ? withNormalizedTransaction(write) : write,
          (cause): BulkBatchError => ({ _tag: "BulkBatchError", batchIndex, rowIndex, rowCount: batch.length, cause }))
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
export type InsertStream<T extends TargetTable> = <Input extends SinkRow<T>, E, R>(
  source: Stream.Stream<Input, E, R> & BulkColumnConstraint<Input, keyof SinkRow<T>>
) => Effect.Effect<void, E | InsertSinkError, R | SqlClient.SqlClient>

/** Establish producer ownership before starting a buffered or concurrent stream. */
export const insertStream = <T extends TargetTable>(table: T, options?: InsertSinkOptions): InsertStream<T> =>
  source => withProducerScope(Stream.run(source, insertSink(table, options)), normalizePostgresDriverError)

type Columns = string | readonly [string, ...string[]]
type Update<T extends TargetTable> = Plan.MutationInputOf<Table.UpdateOf<T>>
type InvalidFeature = UnsupportedFeatures<"postgres"> | typeof Unbound
type Valid<Issues> = [Issues] extends [never] ? unknown : never
type OutOfScope<T extends TargetTable, Sources> = T extends unknown ? Exclude<Sources, Plan.SourceNameOf<T>> : never
type InvalidTarget<T extends TargetTable, C extends Columns> = T extends unknown
  ? C extends ValidateConflictColumnInput<TargetTable, T, C, false> ? never : C : never

// Names alone cannot distinguish same-named tables in different schemas.
// Check direct references against the target and let subqueries bind their own
// columns. EXCLUDED still refers to the insert target across those boundaries.
type Child<P> = P extends readonly (infer Item)[]
  ? Item extends Ast.CaseBranchNode ? Item["when"] | Item["then"]
    : Item extends Ast.JsonBuildObjectEntryNode ? Item["value"] : Item
  : P
type ClauseExpressions<C> = C extends unknown ? C[Extract<keyof C, "correlatedClause" | "having" | "orderBy" | "distinctOn">] : never
type NestedReferences<T, S, Local> = 0 extends (1 & S) ? never
  : S extends Scalar.Any ? ReferenceIssue<T, S, Local>
  : S extends Record<string, unknown> ? NestedReferences<T, S[keyof S], Local> : never
type ReferenceIssue<T, E, Local = never> = 0 extends (1 & E) ? never
  : E extends Scalar.Any & { readonly [Ast.TypeId]: infer N }
    ? N extends Ast.ColumnNode ? N["tableName"] extends Local ? never : InsertColumnIssue<T, E, N>
      : N extends Ast.ExcludedNode ? InsertColumnIssue<T, E, N>
      : N extends Ast.LiteralNode ? never
      : ReferenceIssue<T, Child<N[keyof N]>, Local>
        | (N extends { readonly plan: infer P extends Plan.Plan.Any }
            ? Plan.BindingIssues<P>
              | NestedReferences<T, Plan.SelectionOfPlan<P> | ClauseExpressions<Plan.PlanRequirements<P>>, Local | Plan.ScopedNamesOfPlan<P>>
            : never)
    : never

type AssignmentIssue<T, U> = U extends Scalar.Any
  ? ReferenceIssue<T, U> | Exclude<Scalar.KindOf<U>, "scalar">
  : never

type ReturningIssue<T, S> = 0 extends (1 & S) ? never : S extends Scalar.Any
  ? AssignmentIssue<T, S>
  : S extends Record<string, unknown> ? ReturningIssue<T, S[keyof S]> : never

type Conflict<T extends TargetTable, C extends Columns, U extends Update<T>> = {
  readonly target: C & Valid<InvalidTarget<T, C>>
  readonly update?: U & ActionConstraint<"update", T, U> & UpdateValuesNonEmptyConstraint<U> & Valid<
    | OutOfScope<T, ConflictRequired<{ update: U }, C>>
    | Exclude<ConflictDialect<{ update: U }, C>, "postgres" | "standard">
    | Extract<Plan.MutationRequirements<U>, InvalidFeature>
    | (U extends unknown ? AssignmentIssue<T, U[keyof U]> : never)
  >
}

type Returning<T extends TargetTable, Input extends object, S extends Plan.SelectionShape = ReturningShape<Input>> = {
  readonly returning: ReturningSelection<Input> & Valid<
    | OutOfScope<T, Plan.ExtractRequired<S>>
    | Exclude<Plan.ExtractDialect<S>, "postgres" | "standard">
    | Extract<Plan.SelectionRequirements<S>, InvalidFeature | { readonly excluded: unknown }>
    | ReturningIssue<T, S>
  >
}

type Write = Effect.Effect<void, BulkInsertError | PostgresDriverError, SqlClient.SqlClient>
type Returned<T extends TargetTable, Input extends object, S extends Plan.SelectionShape = ReturningShape<Input>> = Effect.Effect<
  readonly Plan.OutputOfSelection<S, Plan.AddAvailable<{}, Plan.SourceNameOf<T>>>[],
  BulkInsertError | PostgresDriverError | RowDecodeError | CompileError, SqlClient.SqlClient
>

interface Options extends InsertManyOptions {
  readonly returning?: Plan.SelectionShape
}

interface ConflictOptions {
  readonly target: Columns
  readonly update?: Record<string, unknown>
}

// Once the public types have checked each row and action, build ordinary INSERT plans.
const onConflict = Query.onConflict as (target: Columns, options: Pick<ConflictOptions, "update">) => (plan: Plan.Plan.Any) => Plan.Plan.Any
const returning = Query.returning as (selection: Plan.SelectionShape) => (plan: Plan.Plan.Any) => Plan.Plan.Any

const snapshotConflict = (table: TargetTable, { target, update }: ConflictOptions) => {
  const columns = typeof target === "string" ? target : [...target] as [string, ...string[]]
  if (update === undefined) return onConflict(columns, {})
  if (update === null || typeof update !== "object" || Array.isArray(update)) {
    throw new TypeError("update values must be a record")
  }
  return onConflict(columns, { update: readMutationRow(update, Object.keys(table[Table.TypeId].fields)) })
}

const checkReferences = (table: TargetTable, plan: Plan.Plan.Any) => {
  visitQuery(plan, {
    expression(scope, _, node) {
      if (node.kind !== "excluded" && node.kind !== "column") return
      // A subquery may bind the same name to a different local table.
      if (node.kind === "column") {
        for (let local = scope; local.parent; local = local.parent) {
          if (local.aliases.has(node.tableName)) return
        }
      }
      assertInsertColumn(table, node)
    }
  })
}

const write = (
  table: TargetTable, rows: readonly Record<string, unknown>[], options: Options, conflict?: ConflictOptions
): Effect.Effect<
  readonly unknown[] | void, BulkInsertError | PostgresDriverError | RowDecodeError | CompileError, SqlClient.SqlClient
> => Effect.gen(function*() {
  const limit = yield* Effect.try({
    try: () => parameterLimit(options),
    catch: (cause): BulkInsertError => ({ _tag: "BulkInsertError", reason: "invalid-parameter-limit", maxParameters: NaN, cause })
  })
  if (typeof limit !== "number") return yield* Effect.fail(limit)
  // A parameter-budget split renders the same action more than once. Read
  // accessors once per execution, including nested RETURNING selections.
  const { action, project, output } = yield* Effect.try({
    try: () => {
      const selection = options.returning
      const output: unknown[] | undefined = selection === undefined ? undefined : []
      const action = rows.length && conflict ? snapshotConflict(table, conflict) : undefined
      const project = rows.length && selection !== undefined ? returning(selection) : undefined
      return { action, project, output }
    },
    catch: (cause): BulkInsertError => ({ _tag: "BulkInsertError", reason: "invalid-row", maxParameters: limit, cause })
  })
  if (rows.length === 0) return output
  return yield* withNormalizedTransaction(Effect.gen(function*() {
    let checkScope = project !== undefined || action !== undefined
    yield* writeRows(table, rows, limit, 0, {
      modify(insert) {
        const plan = action ? action(insert) : insert
        const result = project ? project(plan) : plan
        if (checkScope) {
          checkReferences(table, result)
          checkScope = false
        }
        return result
      },
      ...(output && {
        receive: (plan, query, result) => Effect.try({
          try: () => {
            for (const row of decodeRows(query, plan, result, { rowOffset: output.length })) output.push(row)
          },
          catch: (error) => typeof error === "object" && error !== null && "_tag" in error && error._tag === "RowDecodeError"
            ? error as RowDecodeError : toCompileError(error)
        })
      })
    })
    return output
  }))
})

/** Insert atomically. A RETURNING selection decodes the rows returned by PostgreSQL. */
export function insert<T extends TargetTable, const Input extends readonly InsertRow<T>[], const S extends object>(
  table: T, rows: BulkRows<T, Input>, options: InsertManyOptions & Returning<T, S>
): Returned<T, S>
export function insert<T extends TargetTable, const Input extends readonly InsertRow<T>[]>(
  table: T, rows: BulkRows<T, Input>, options?: InsertManyOptions & { readonly returning?: never }
): Write
export function insert(table: TargetTable, rows: readonly Record<string, unknown>[], options: Options = {}) {
  return write(table, rows, options)
}

/** Atomically insert or update. Omit update for DO NOTHING. Match returned rows by key, never position. */
export function upsert<
  T extends TargetTable, const Input extends readonly InsertRow<T>[], const C extends Columns,
  const S extends object, U extends Update<T> = never
>(
  table: T, rows: BulkRows<T, Input>, options: InsertManyOptions & Conflict<T, C, U> & Returning<T, S>
): Returned<T, S>
export function upsert<
  T extends TargetTable, const Input extends readonly InsertRow<T>[], const C extends Columns,
  U extends Update<T> = never
>(
  table: T, rows: BulkRows<T, Input>, options: InsertManyOptions & Conflict<T, C, U> & { readonly returning?: never }
): Write
export function upsert(table: TargetTable, rows: readonly Record<string, unknown>[], options: Options & ConflictOptions) {
  return write(table, rows, options, options)
}
