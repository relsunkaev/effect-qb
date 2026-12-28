import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import * as Stream from "effect/Stream"

import type * as Query from "./query/plan.js"
import type * as Renderer from "./renderer.js"
import type { FlatRow, RowDecodeError } from "./row-decoder.js"
import { QueryRenderError, type CompileError } from "./compiler.js"
import type { Executor } from "./execution/contract.js"
import { driver, driverExecutor } from "./execution/driver.js"
import { makeExecutor } from "./execution/runtime.js"
import { sqlClientDriver } from "./execution/sql-client.js"

export { driver }
export { streamFromSqlClient } from "./execution/sql-client.js"
export { hasWriteCapability } from "./query/analysis.js"
export { explainQuery } from "./execution/explain.js"
export type { Executor, PreparedStatement, Guarded } from "./execution/contract.js"
export {
  readOnly, requireMutationFilter, withObserver, withPolicy, withTracing,
  type ExecutionEvent, type ExecutionObserver, type ExecutionPolicy, type ExecutionOperation, type QueryPolicyError
} from "./execution/options.js"
export { ParameterEncodingError, QueryRenderError, type CompileError } from "./compiler.js"
export { UnsupportedCapabilityError } from "./query/requirements.js"
export { decodeChunk, decodeRows, formatRowDecodeError, makeRowDecoder, remapRows } from "./row-decoder.js"
export type { DecodeOptions, DriverMode, FlatRow, RowDecodeError } from "./row-decoder.js"

/** Driver-level result metadata retained alongside returned rows. */
export interface DriverResult {
  readonly rows: ReadonlyArray<FlatRow>
  readonly affectedRows?: number
  readonly insertId?: string | number | bigint
}

/** Decoded execution result plus portable mutation metadata when available. */
export interface ExecutionResult<Row> {
  readonly rows: ReadonlyArray<Row>
  readonly affectedRows?: number
  readonly insertId?: string | number | bigint
}

/** Failure raised when an execution result violates a requested cardinality. */
export interface ResultCardinalityError {
  readonly _tag: "ResultCardinalityError"
  readonly expected: "zeroOrOne" | "exactlyOne" | "nonEmpty"
  readonly actual: number
}

/** Reusable execution handle for one immutable query plan. */
export interface PreparedQuery<Row, Error = never, Context = never> {
  readonly execute: Effect.Effect<ReadonlyArray<Row>, Error, Context>
  readonly executeResult: Effect.Effect<ExecutionResult<Row>, Error, Context>
  readonly stream: Stream.Stream<Row, Error, Context>
}

export interface ExplainOptions {
  readonly analyze?: boolean
  readonly format?: "text" | "json"
}

/**
 * Driver that executes already-rendered SQL.
 *
 * Drivers operate on rendered SQL plus projection metadata and return flat
 * alias-keyed rows. Executors then normalize raw driver values into the
 * canonical runtime contract, validate them against runtime schemas, and remap
 * aliases back into the nested result shape.
 */
export interface Driver<
  Dialect extends string = string,
  Error = never,
  Context = never
> {
  readonly dialect: Dialect
  execute<Row>(
    query: Renderer.RenderedQuery<Row, Dialect>
  ): Effect.Effect<ReadonlyArray<FlatRow>, Error, Context>
  executeResult?<Row>(
    query: Renderer.RenderedQuery<Row, Dialect>
  ): Effect.Effect<DriverResult, Error, Context>
  stream<Row>(
    query: Renderer.RenderedQuery<Row, Dialect>
  ): Stream.Stream<FlatRow, Error, Context>
}

interface ExecutorBase<Dialect extends string, Error, Context> {
  readonly dialect: Dialect
  execute<P extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<P, Dialect>
  ): Effect.Effect<Query.ResultRows<P>, Error, Context>
  executeResult?<P extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<P, Dialect>
  ): Effect.Effect<ExecutionResult<Query.ResultRow<P>>, Error, Context>
  stream<P extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<P, Dialect>
  ): Stream.Stream<Query.ResultRow<P>, Error, Context>
  explain?(plan: Query.Plan.Any, options?: ExplainOptions): Effect.Effect<readonly FlatRow[], Error, Context>
}

/** Requires an execution effect to contain at most one row. */
export const atMostOne = <Row, Error, Context>(
  self: Effect.Effect<ReadonlyArray<Row>, Error, Context>
): Effect.Effect<Option.Option<Row>, Error | ResultCardinalityError, Context> =>
  Effect.flatMap(self, (rows) =>
    rows.length <= 1
      ? Effect.succeed(rows.length === 0 ? Option.none() : Option.some(rows[0]!))
      : Effect.fail({
          _tag: "ResultCardinalityError",
          expected: "zeroOrOne",
          actual: rows.length
        } satisfies ResultCardinalityError))

/** Requires an execution effect to contain exactly one row. */
export const exactlyOne = <Row, Error, Context>(
  self: Effect.Effect<ReadonlyArray<Row>, Error, Context>
): Effect.Effect<Row, Error | ResultCardinalityError, Context> =>
  Effect.flatMap(self, (rows) =>
    rows.length === 1
      ? Effect.succeed(rows[0]!)
      : Effect.fail({
          _tag: "ResultCardinalityError",
          expected: "exactlyOne",
          actual: rows.length
        } satisfies ResultCardinalityError))

/** Requires an execution effect to contain at least one row. */
export const nonEmpty = <Row, Error, Context>(
  self: Effect.Effect<ReadonlyArray<Row>, Error, Context>
): Effect.Effect<readonly [Row, ...Row[]], Error | ResultCardinalityError, Context> =>
  Effect.flatMap(self, (rows) =>
    rows.length > 0
      ? Effect.succeed(rows as readonly [Row, ...Row[]])
      : Effect.fail({
          _tag: "ResultCardinalityError",
          expected: "nonEmpty",
          actual: 0
        } satisfies ResultCardinalityError))

/** Adds the standard result/cardinality contract to an executor implementation. */
export const withResultContracts = <
  Dialect extends string,
  Error,
  Context
>(
  base: ExecutorBase<Dialect, Error, Context>
): Executor<Dialect, Error, Context> => {
  // Plan callbacks have no way to receive bound SQL or a statement's input.
  const unsupported = () => new QueryRenderError(new TypeError("Custom executors accept query plans only"))
  return makeExecutor({
    dialect: base.dialect,
    explain: base.explain !== undefined,
    execute({ request, plan, operation, options, notify }) {
      if (request !== plan) return Effect.fail(unsupported())
      notify({ stage: "executing" })
      if (operation === "executeResult" && base.executeResult) return base.executeResult(plan as never)
      const result = operation === "explain" && base.explain ? base.explain(plan, options) : base.execute(plan as never)
      return Effect.map(result, (rows) => ({ rows }))
    },
    stream({ request, plan, notify }) {
      if (request !== plan) return Stream.fail(unsupported())
      notify({ stage: "executing" })
      return base.stream(plan as never)
    }
  })
}

/**
 * Constructs an executor from a dialect and implementation callback.
 */
export const make = <
  Dialect extends string,
  Error = never,
  Context = never
>(
  dialect: Dialect,
  execute: <PlanValue extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<PlanValue, Dialect>
  ) => Effect.Effect<Query.ResultRows<PlanValue>, Error, Context>
): Executor<Dialect, Error, Context> => withResultContracts({
  dialect,
  execute,
  stream(plan) {
    return Stream.fromIterableEffect(execute(plan))
  }
})

/**
 * Creates an executor by composing a renderer with a rendered-query driver.
 *
 * This is the concrete render -> run -> decode pipeline:
 * 1. render a complete query plan into SQL + params
 * 2. execute that rendered query through the driver
 * 3. normalize and decode flat alias-keyed rows into nested objects
 */
export const fromDriver = <
  Dialect extends string,
  Error = never,
  Context = never
>(
  renderer: Renderer.Renderer<Dialect>,
  sqlDriver: Driver<NoInfer<Dialect>, Error, Context>
): Executor<Dialect, Error | CompileError | RowDecodeError, Context, Error | CompileError | RowDecodeError, undefined> =>
  driverExecutor(renderer, sqlDriver)

export const fromSqlClient = <Dialect extends string>(
  renderer: Renderer.Renderer<Dialect>
): Executor<Dialect, SqlError.SqlError | CompileError | RowDecodeError, SqlClient.SqlClient, SqlError.SqlError | CompileError | RowDecodeError, undefined> =>
  fromDriver(renderer, sqlClientDriver(renderer.dialect))

/**
 * Runs an effect within the ambient `effect/sql` transaction service.
 *
 * Nested calls rely on the underlying client transaction implementation for
 * savepoint behavior.
 */
export const withTransaction = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | SqlError.SqlError, R | SqlClient.SqlClient> =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => sql.withTransaction(effect))
  )
