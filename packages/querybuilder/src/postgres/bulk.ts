import * as Effect from "effect/Effect"
import * as Sink from "effect/Sink"
import type * as SqlClient from "effect/sql/SqlClient"
import { toCompileError, type CompileError } from "../internal/compiler.js"
import type * as Ast from "../internal/expression-ast.js"
import type { Unbound } from "../internal/parameter.js"
import type { ReturningSelection } from "../internal/query/dsl-selection-types.js"
import type {
  ActionConstraint, ConflictDialect, ConflictRequired, UpdateValuesNonEmptyConstraint, ValidateConflictColumnInput
} from "../internal/query/dsl-source-types.js"
import type * as Plan from "../internal/query/plan.js"
import type { UnsupportedFeatures } from "../internal/query/requirements.js"
import { decodeRows, type RowDecodeError } from "../internal/row-decoder.js"
import type * as Scalar from "../internal/scalar.js"
import type * as Table from "../internal/table.js"
import * as Query from "../standard/query.js"
import {
  parameterLimit, writeRows, type BulkInsertError, type BulkRows, type InsertManyOptions, type InsertRow, type TargetTable
} from "./bulk-insert.js"
import type { PostgresDriverError } from "./errors/index.js"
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

/** Pull the next batch only after its predecessor succeeds. Upstream failures skip the partial batch. */
export const insertSink = <T extends TargetTable>(
  table: T, options: InsertSinkOptions = {}
): Sink.Sink<void, InsertRow<T>, never, InsertSinkError, SqlClient.SqlClient> => {
  const { batchSize = 1_000, transaction = "all" } = options
  const limit = parameterLimit(options)
  if (typeof limit !== "number") return Sink.fail(limit)
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    return Sink.fail({ _tag: "BulkConfigurationError", option: "batchSize", value: batchSize } as const)
  }
  if (transaction !== "all" && transaction !== "batch") {
    return Sink.fail({ _tag: "BulkConfigurationError", option: "transaction", value: transaction } as const)
  }
  // Sink.make in Effect 4.0.0 signals success as a failed pull. Use the
  // transform contract shared by all supported versions and return its End.
  return Sink.fromTransform<InsertRow<T>, void, InsertSinkError, SqlClient.SqlClient>((upstream, scope) => {
    const consume = Effect.gen(function*() {
      let batch: InsertRow<T>[] = []
      let rowIndex = 0
      let batchIndex = 0
      const flush = () => {
        const write = writeRows(table, batch, limit, rowIndex)
        return Effect.mapError(transaction === "batch" ? withNormalizedTransaction(write) : write,
          (cause): BulkBatchError => ({ _tag: "BulkBatchError", batchIndex, rowIndex, rowCount: batch.length, cause }))
      }
      const end = yield* Sink.forEachArray((chunk: readonly InsertRow<T>[]) => Effect.gen(function*() {
        for (const row of chunk) {
          batch.push(row)
          if (batch.length < batchSize) continue
          yield* flush()
          rowIndex += batch.length
          batchIndex++
          batch = []
        }
      })).transform(upstream, scope)
      if (batch.length) yield* flush()
      return end
    })
    if (transaction === "batch") return consume
    // Effect 4.0 also passes upstream failures through the sink. Only errors
    // from our transaction controls should undergo SQL normalization.
    return consume.pipe(
      Effect.mapError(cause => ({ _tag: "StreamFailure" as const, cause })),
      withNormalizedTransaction,
      Effect.mapError(error => error._tag === "StreamFailure" ? error.cause : error)
    )
  })
}

type Columns = string | readonly [string, ...string[]]
type Update<T extends TargetTable> = Plan.MutationInputOf<Table.UpdateOf<T>>
type InvalidFeature = UnsupportedFeatures<"postgres"> | typeof Unbound
type Valid<Issues> = [Issues] extends [never] ? unknown : never
type OutOfScope<T extends TargetTable, Sources> = T extends unknown ? Exclude<Sources, Plan.SourceNameOf<T>> : never
type InvalidTarget<T extends TargetTable, C extends Columns> = T extends unknown
  ? C extends ValidateConflictColumnInput<TargetTable, T, C, false> ? never : C : never

// EXCLUDED is not a regular table dependency. Follow expression children,
// including CASE branches and JSON object entries, but never literal payloads.
type MatchingColumn<E extends Scalar.Any> = {
  readonly [Scalar.TypeId]: Pick<E[typeof Scalar.TypeId], "runtime" | "dbType" | "nullability">
}
type Child<P> = P extends readonly (infer Item)[]
  ? Item extends Ast.CaseBranchNode ? Item["when"] | Item["then"]
    : Item extends Ast.JsonBuildObjectEntryNode ? Item["value"] : Item
  : P
type ExcludedIssue<T, E> = 0 extends (1 & E) ? never
  : E extends Scalar.Any & { readonly [Ast.TypeId]: infer N }
    ? N extends Ast.ExcludedNode<infer Name, infer Source>
      ? T extends TargetTable & Record<Name, MatchingColumn<E>>
        ? Exclude<Source, T[typeof Table.TypeId]["name"]> | Exclude<Name, keyof T[typeof Table.TypeId]["fields"]>
        : Name
      : N extends Ast.LiteralNode ? never : ExcludedIssue<T, Child<N[keyof N]>>
    : never

type AssignmentIssue<T, U> = U extends Scalar.Any
  ? ExcludedIssue<T, U> | Exclude<Scalar.KindOf<U>, "scalar">
  : never

type ReturningIssue<S> = 0 extends (1 & S) ? never : S extends Scalar.Any
  ? ExcludedIssue<undefined, S> | Exclude<Scalar.KindOf<S>, "scalar">
  : S extends Record<string, unknown> ? ReturningIssue<S[keyof S]> : never

type Conflict<T extends TargetTable, C extends Columns, U extends Update<T>> = {
  readonly target: C & Valid<InvalidTarget<T, C>>
  readonly update?: U & ActionConstraint<"update", T, U> & UpdateValuesNonEmptyConstraint<U> & Valid<
    | OutOfScope<T, ConflictRequired<{ update: U }, C>>
    | Exclude<ConflictDialect<{ update: U }, C>, "postgres" | "standard">
    | Extract<Plan.MutationRequirements<U>, InvalidFeature>
    | (U extends unknown ? AssignmentIssue<T, U[keyof U]> : never)
  >
}

type Returning<T extends TargetTable, S extends Plan.SelectionShape> = {
  readonly returning: ReturningSelection<S> & Valid<
    | OutOfScope<T, Plan.ExtractRequired<S>>
    | Exclude<Plan.ExtractDialect<S>, "postgres" | "standard">
    | Extract<Plan.SelectionRequirements<S>, InvalidFeature>
    | ReturningIssue<S>
  >
}

type Write = Effect.Effect<void, BulkInsertError | PostgresDriverError, SqlClient.SqlClient>
type Returned<T extends TargetTable, S extends Plan.SelectionShape> = Effect.Effect<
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

const write = (
  table: TargetTable, rows: readonly Record<string, unknown>[], options: Options, conflict?: ConflictOptions
): Effect.Effect<
  readonly unknown[] | void, BulkInsertError | PostgresDriverError | RowDecodeError | CompileError, SqlClient.SqlClient
> => {
  const limit = parameterLimit(options)
  if (typeof limit !== "number") return Effect.fail(limit)
  if (rows.length === 0) return Effect.succeed(options.returning === undefined ? undefined : [])
  return withNormalizedTransaction(Effect.gen(function*() {
    const output: unknown[] | undefined = options.returning === undefined ? undefined : []
    yield* writeRows(table, rows, limit, 0, {
      modify(insert) {
        const plan = conflict ? onConflict(conflict.target, { update: conflict.update })(insert) : insert
        return options.returning === undefined ? plan : returning(options.returning)(plan)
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
}

/** Insert atomically. A RETURNING selection decodes the rows returned by PostgreSQL. */
export function insert<T extends TargetTable, Input extends InsertRow<T>, const S extends Plan.SelectionShape>(
  table: T, rows: BulkRows<T, Input>, options: InsertManyOptions & Returning<T, S>
): Returned<T, S>
export function insert<T extends TargetTable, Input extends InsertRow<T>>(
  table: T, rows: BulkRows<T, Input>, options?: InsertManyOptions & { readonly returning?: never }
): Write
export function insert(table: TargetTable, rows: readonly Record<string, unknown>[], options: Options = {}) {
  return write(table, rows, options)
}

/** Atomically insert or update. Omit update for DO NOTHING. Match returned rows by key, never position. */
export function upsert<
  T extends TargetTable, Input extends InsertRow<T>, const C extends Columns,
  const S extends Plan.SelectionShape, U extends Update<T> = never
>(
  table: T, rows: BulkRows<T, Input>, options: InsertManyOptions & Conflict<T, C, U> & Returning<T, S>
): Returned<T, S>
export function upsert<
  T extends TargetTable, Input extends InsertRow<T>, const C extends Columns,
  U extends Update<T> = never
>(
  table: T, rows: BulkRows<T, Input>, options: InsertManyOptions & Conflict<T, C, U> & { readonly returning?: never }
): Write
export function upsert(table: TargetTable, rows: readonly Record<string, unknown>[], options: Options & ConflictOptions) {
  return write(table, rows, options, options)
}
