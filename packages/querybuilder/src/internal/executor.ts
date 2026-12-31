import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"
import type * as Stream from "effect/Stream"
import type * as Renderer from "./renderer.js"
import type { FlatRow, RowDecodeError } from "./row-decoder.js"
import type { CompileError } from "./compiler.js"
import type { Executor } from "./execution/contract.js"
import type { DriverTransport } from "./execution/outcome.js"
import type { StreamDriver } from "./execution/driver.js"
import { driverExecutor } from "./execution/driver-executor.js"
import { postgresTransport } from "./execution/postgres-stream.js"
import { sqlClientDriver, streamRows } from "./execution/sql-client.js"

export { driver } from "./execution/driver.js"
export { atMostOne, exactlyOne, nonEmpty, type ResultCardinalityError } from "./execution/cardinality.js"
export { make, withResultContracts } from "./execution/custom.js"
export { withTransaction } from "./execution/transaction.js"
export { hasWriteCapability } from "./query/analysis.js"
export { explainQuery } from "./execution/explain.js"
export { preciseErrors, type Executor, type PreparedStatement, type Guarded, type Precise } from "./execution/contract.js"
export type { Streaming, DriverTransport, Buffered, Builtin, ParameterError } from "./execution/outcome.js"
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

/** Reusable execution handle for one immutable query plan. */
export interface PreparedQuery<
  Row, Error = never, Context = never, Rows extends readonly Row[] = readonly Row[], Result = ExecutionResult<Row>
> {
  readonly execute: Effect.Effect<Rows, Error, Context>
  readonly executeResult: Effect.Effect<Result, Error, Context>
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
  Context = never,
  const D extends StreamDriver<NoInfer<Dialect>, Error, Context> = StreamDriver<Dialect, Error, Context>
>(
  renderer: Renderer.Renderer<Dialect>,
  sqlDriver: StreamDriver<NoInfer<Dialect>, Error, Context> & D
): Executor<Dialect, Error | CompileError | RowDecodeError, Context, Error | CompileError | RowDecodeError, undefined,
  DriverTransport<D, Error>> =>
  driverExecutor(renderer, sqlDriver)

export const fromSqlClient = <Dialect extends string>(
  renderer: Renderer.Renderer<Dialect>
): Executor<Dialect, SqlError.SqlError | CompileError | RowDecodeError, SqlClient.SqlClient,
  SqlError.SqlError | CompileError | RowDecodeError, undefined,
  DriverTransport<{ readonly streaming: Dialect extends "sqlite" ? "buffered" : "driver" }, SqlError.SqlError>> =>
  driverExecutor(renderer, sqlClientDriver(renderer.dialect, undefined, postgresTransport))

export const streamFromSqlClient = <Dialect extends string>(
  query: Renderer.RenderedQuery<unknown, Dialect>
): Stream.Stream<FlatRow, SqlError.SqlError, SqlClient.SqlClient> => streamRows(query, postgresTransport)
