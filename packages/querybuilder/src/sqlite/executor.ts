import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"

import { normalizedTransaction } from "../internal/execution/transaction.js"
import type { Builtin, DriverTransport, Transport } from "../internal/execution/outcome.js"
import { checkedMappings, type CheckedMappings, type ValidatedMappings as CheckedValueMappings } from "../internal/execution/value-mappings.js"
import { dialectClient, sqlClientDriver, type ClientLayer as CheckedLayer, type DialectClient } from "../internal/execution/sql-client.js"
import { make as makeCustom } from "../internal/execution/custom.js"
import type * as CoreExecutor from "../internal/executor.js"
import type { ErrorFor } from "../internal/execution/contract.js"
import type { StreamDriver } from "../internal/execution/driver.js"
import { checkRendererOptions, driverExecutor, type RendererOptions } from "../internal/execution/driver-executor.js"
import type * as RowDecoder from "../internal/row-decoder.js"
import type * as CoreQuery from "../internal/query/plan.js"
import * as CoreRenderer from "../internal/renderer.js"
import type * as Expression from "../internal/scalar.js"
import type { SqliteDatatypeFamily, SqliteDatatypeKind } from "./datatypes/spec.js"
import { renderSqlitePlan } from "./internal/renderer.js"
import {
  narrowSqliteDriverErrorForReadQuery,
  normalizeSqliteDriverError,
  type SqliteDriverError,
  type SqliteReadQueryError
} from "./errors/index.js"

export type FlatRow = RowDecoder.FlatRow
/** Runtime decode failure raised after SQL execution but before row remapping. */
export type RowDecodeError = RowDecoder.RowDecodeError
/** Safe by default; input reporting is an explicit debugging opt-in. */
export { formatRowDecodeError } from "../internal/row-decoder.js"
export type Driver<Error = never, Context = never> = StreamDriver<"sqlite", Error, Context>
export type Executor<Error = never, Context = never> = CoreExecutor.Executor<"sqlite", Error, Context>
export type Renderer = CoreRenderer.Renderer<"sqlite">
export { preciseErrors, type Guarded, type Precise } from "../internal/execution/contract.js"
export type { DialectClient, ClientMismatch } from "../internal/execution/sql-client.js"
export type { Builtin, DriverTransport, Streaming } from "../internal/execution/outcome.js"
type Kinds = typeof import("./datatypes/spec.js").sqliteDatatypeKinds

export interface ValidatedMappings<Mode extends RowDecoder.DriverMode>
  extends CheckedValueMappings<ValueMappings, "sqlite", Mode> {}

/** The decoder maps raw wire data to stored values. Normalized rows skip that step. */
export const valueMappings = <Mode extends RowDecoder.DriverMode = "raw">(
  mappings: CheckedMappings<Kinds, NoInfer<Mode>>,
  ...mode: [mode: Mode] | ([Mode] extends ["raw"] ? [] : never)
): ValidatedMappings<Mode> =>
  checkedMappings<Kinds, "sqlite", Mode>("sqlite", mappings, mode[0])

export type ValueMappings = Expression.DriverValueMappingsFor<SqliteDatatypeKind | "uuid", SqliteDatatypeFamily | "uuid">
/** Optional renderer / driver overrides for the standard SQLite executor pipeline. */
type Options = RendererOptions<"sqlite", ValueMappings> & {
  /** Retain rejected values in schema issues for local debugging. */
  readonly reportInput?: boolean
}

export type MakeOptions<Error = never, Context = never> = Options & { readonly driver?: Driver<Error, Context> }
/** Standard composed error shape for SQLite executors. */
export type SqliteExecutorError = SqliteDriverError | RowDecodeError | CoreExecutor.CompileError
/** Read-query error surface emitted by built-in SQLite executors. */
export type SqliteQueryError<PlanValue extends CoreQuery.Plan.Any> =
  ErrorFor<PlanValue, SqliteReadQueryError | RowDecodeError | CoreExecutor.CompileError, SqliteExecutorError>

export {
  readOnly, requireMutationFilter, withObserver, withPolicy, withTracing,
  type ExecutionEvent, type ExecutionObserver, type ExecutionPolicy, type QueryPolicyError
} from "../internal/execution/options.js"
export { ParameterEncodingError, QueryRenderError } from "../internal/compiler.js"
export { UnsupportedCapabilityError } from "../internal/query/requirements.js"

/** Pipeable execution cardinality helpers. */
export { atMostOne, exactlyOne, nonEmpty } from "../internal/execution/cardinality.js"

/** Runs an effect within the ambient SQLite SQL transaction service. */
export { withTransaction } from "../internal/execution/transaction.js"

/** Normalize SqlError failures across the body and transaction controls. */
export const withNormalizedTransaction = /*#__PURE__*/ normalizedTransaction(normalizeSqliteDriverError)

/** SQLite executor whose error channel narrows based on the query plan. */
export interface QueryExecutor<Context = never, T extends Transport = Transport> extends CoreExecutor.Executor<
  "sqlite", SqliteExecutorError, Context, SqliteReadQueryError | RowDecodeError | CoreExecutor.CompileError,
  undefined, T
> {}

const rendererFor = (options: Options) => {
  checkRendererOptions(options)
  return options.renderer ?? CoreRenderer.makeTrusted(
    "sqlite",
    (plan) => renderSqlitePlan(plan, { valueMappings: options.valueMappings })
  )
}

const checked = /* @__PURE__ */ dialectClient("sqlite")
export interface ClientLayer extends CheckedLayer<"sqlite"> {}
/** Validate a matching Effect SQL client when the layer is built. */
export const clientLayer = (): ClientLayer => checked.layer

/** Require this dialect's validated service instead of an ambient SQL client. */
export const fromClient = (options: Options & { readonly driver?: never } = {}):
  QueryExecutor<DialectClient<"sqlite">, Builtin<"buffered">> =>
  fromDriver(rendererFor(options), checked.driver(), options)

/**
 * Creates the standard SQLite executor pipeline.
 *
 * By default this uses the built-in SQLite renderer plus the ambient
 * `effect/sql` `SqlClient`. Advanced callers can override the renderer,
 * driver, or both.
 */
export function make<Error = never, Context = never, D extends Driver<Error, Context> = Driver<Error, Context>>(
  options: MakeOptions<Error, Context> & { readonly driver: D }
): QueryExecutor<Context, DriverTransport<D>>
export function make(options?: Options & { readonly driver?: undefined }): QueryExecutor<SqlClient.SqlClient, Builtin<"buffered">>
export function make<Error = never, Context = never>(
  options?: MakeOptions<Error, Context>
): QueryExecutor<SqlClient.SqlClient | Context>
export function make<Error = never, Context = never>(
  options: MakeOptions<Error, Context> = {}
): QueryExecutor<SqlClient.SqlClient | Context> {
  const renderer = rendererFor(options)
  if (options.driver) return fromDriver(renderer, options.driver, options)
  return fromDriver(renderer, sqlClientDriver("sqlite"), options)
}

/** Creates a SQLite-specialized executor from a typed implementation callback. */
export const custom = <
  Error = never,
  Context = never
>(
  execute: <PlanValue extends CoreQuery.Plan.Any>(
    plan: CoreQuery.DialectCompatiblePlan<PlanValue, "sqlite">
  ) => Effect.Effect<CoreQuery.ResultRows<PlanValue>, Error, Context>
): CoreExecutor.Executor<"sqlite", Error, Context, Error, never, CoreExecutor.Buffered<Error>> =>
  makeCustom("sqlite", execute)

/** Constructs a SQLite-specialized SQL driver. */
export { sqliteDriver as driver } from "../internal/execution/driver.js"

const fromDriver = <Error, Context, T extends Transport = Transport>(
  renderer: Renderer,
  driver: Driver<Error, Context>,
  decode: RowDecoder.DecodeOptions
): QueryExecutor<Context, T> => driverExecutor(renderer, driver, {
  dialect: "sqlite",
  decode,
  normalize(error, rendered, write) {
    const normalized = normalizeSqliteDriverError(error, rendered)
    return write ? normalized : narrowSqliteDriverErrorForReadQuery(normalized)
  }
})
