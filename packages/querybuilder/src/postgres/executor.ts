import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"

import type { Builtin, DriverTransport, Transport } from "../internal/execution/outcome.js"
import { checkedMappings, type CheckedMappings, type ValidatedMappings as CheckedValueMappings } from "../internal/execution/value-mappings.js"
import { postgresTransport } from "../internal/execution/postgres-stream.js"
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
import type { PostgresDatatypeFamily, PostgresDatatypeKind } from "./datatypes/spec.js"
import { renderPostgresPlan } from "./internal/renderer.js"
import {
  narrowPostgresDriverErrorForReadQuery,
  normalizePostgresDriverError,
  type PostgresDriverError,
  type PostgresReadQueryError
} from "./errors/index.js"

/** Postgres-specialized flat row returned by SQL drivers. */
export type FlatRow = RowDecoder.FlatRow
/** Runtime decode failure raised after SQL execution but before row remapping. */
export type RowDecodeError = RowDecoder.RowDecodeError
/** Safe by default; input reporting is an explicit debugging opt-in. */
export { formatRowDecodeError } from "../internal/row-decoder.js"
/** Postgres-specialized rendered-query driver. */
export type Driver<Error = never, Context = never> = StreamDriver<"postgres", Error, Context>
/** Postgres-specialized executor contract. */
export type Executor<Error = never, Context = never> = CoreExecutor.Executor<"postgres", Error, Context>
/** Postgres-specialized renderer contract. */
export type Renderer = CoreRenderer.Renderer<"postgres">
export { preciseErrors, type Guarded, type Precise } from "../internal/execution/contract.js"
export type { DialectClient, ClientMismatch } from "../internal/execution/sql-client.js"
export type { Builtin, DriverTransport, Streaming } from "../internal/execution/outcome.js"
type Kinds = typeof import("./datatypes/spec.js").postgresDatatypeKinds

export interface ValidatedMappings<Mode extends RowDecoder.DriverMode>
  extends CheckedValueMappings<ValueMappings, "postgres", Mode> {}

/** The decoder maps raw wire data to stored values. Normalized rows skip that step. */
export const valueMappings = <Mode extends RowDecoder.DriverMode = "raw">(
  mappings: CheckedMappings<Kinds, NoInfer<Mode>>,
  ...mode: [mode: Mode] | ([Mode] extends ["raw"] ? [] : never)
): ValidatedMappings<Mode> =>
  checkedMappings<Kinds, "postgres", Mode>("postgres", mappings, mode[0])

export type ValueMappings = Expression.DriverValueMappingsFor<PostgresDatatypeKind, PostgresDatatypeFamily>
/** PostgreSQL EXPLAIN options. ANALYZE executes the read query. */
export type ExplainOptions = import("../internal/execution/explain.js").ExplainOptionsFor<"postgres">
/** Optional renderer / driver overrides for the standard Postgres executor pipeline. */
type Options = RendererOptions<"postgres", ValueMappings> & {
  /** Retain rejected values in schema issues for local debugging. */
  readonly reportInput?: boolean
}

export type MakeOptions<Error = never, Context = never> = Options & { readonly driver?: Driver<Error, Context> }
/** Standard composed error shape for Postgres executors. */
export type PostgresExecutorError = PostgresDriverError | RowDecodeError | CoreExecutor.CompileError
/** Read-query error surface emitted by built-in Postgres executors. */
export type PostgresQueryError<PlanValue extends CoreQuery.Plan.Any> =
  ErrorFor<PlanValue, PostgresReadQueryError | RowDecodeError | CoreExecutor.CompileError, PostgresExecutorError>

export {
  readOnly, requireMutationFilter, withObserver, withPolicy, withTracing,
  type ExecutionEvent, type ExecutionObserver, type ExecutionPolicy, type QueryPolicyError
} from "../internal/execution/options.js"
export { ParameterEncodingError, QueryRenderError } from "../internal/compiler.js"
export { UnsupportedCapabilityError } from "../internal/query/requirements.js"

/** Pipeable execution cardinality helpers. */
export { atMostOne, exactlyOne, nonEmpty } from "../internal/execution/cardinality.js"

/** Runs an effect within the ambient Postgres SQL transaction service. */
export { withTransaction, withNormalizedTransaction, type TransactionIsolationError, type TransactionIsolationLevel, type TransactionOptions } from "./transaction.js"
export { insertMany, type BulkInsertError, type InsertManyOptions } from "./bulk-insert.js"

/** Postgres executor whose error channel narrows based on the query plan. */
export interface QueryExecutor<Context = never, T extends Transport = Transport> extends CoreExecutor.Executor<
  "postgres", PostgresExecutorError, Context, PostgresReadQueryError | RowDecodeError | CoreExecutor.CompileError,
  ExplainOptions, T
> {}

/** Constructs a Postgres-specialized SQL driver. */
export { postgresDriver as driver } from "../internal/execution/driver.js"

const fromDriver = <Error, Context, T extends Transport = Transport>(
  renderer: Renderer,
  driver: Driver<Error, Context>,
  decode: RowDecoder.DecodeOptions
): QueryExecutor<Context, T> => driverExecutor(renderer, driver, {
  dialect: "postgres",
  decode,
  normalize(error, rendered, write) {
    const normalized = normalizePostgresDriverError(error, rendered)
    return write ? normalized : narrowPostgresDriverErrorForReadQuery(normalized)
  }
})

const toResult = (raw: unknown): CoreExecutor.DriverResult => {
  const result = raw as {
    readonly rows?: ReadonlyArray<FlatRow>
    readonly rowCount?: number | null
  }
  return {
    rows: result.rows ?? [],
    ...(typeof result.rowCount === "number" ? { affectedRows: result.rowCount } : {})
  }
}

const rendererFor = (options: Options) => {
  checkRendererOptions(options)
  return options.renderer ?? CoreRenderer.makeTrusted(
    "postgres",
    (plan) => renderPostgresPlan(plan, { valueMappings: options.valueMappings })
  )
}

const checked = /* @__PURE__ */ dialectClient("postgres", postgresTransport)
export interface ClientLayer extends CheckedLayer<"postgres"> {}
/** Validate a matching Effect SQL client when the layer is built. */
export const clientLayer = (): ClientLayer => checked.layer

/** Require this dialect's validated service instead of an ambient SQL client. */
export const fromClient = (options: Options & { readonly driver?: never } = {}):
  QueryExecutor<DialectClient<"postgres">, Builtin<"incremental">> =>
  fromDriver(rendererFor(options), checked.driver(toResult), options)

/**
 * Creates the standard Postgres executor pipeline.
 *
 * By default this uses the built-in Postgres renderer plus the ambient
 * `effect/sql` `SqlClient`. Advanced callers can override the renderer,
 * driver, or both.
 */
export function make<Error = never, Context = never, D extends Driver<Error, Context> = Driver<Error, Context>>(
  options: MakeOptions<Error, Context> & { readonly driver: D }
): QueryExecutor<Context, DriverTransport<D>>
export function make(options?: Options & { readonly driver?: undefined }): QueryExecutor<SqlClient.SqlClient, Builtin<"driver">>
export function make<Error = never, Context = never>(
  options?: MakeOptions<Error, Context>
): QueryExecutor<SqlClient.SqlClient | Context>
export function make<Error = never, Context = never>(
  options: MakeOptions<Error, Context> = {}
): QueryExecutor<SqlClient.SqlClient | Context> {
  const renderer = rendererFor(options)
  if (options.driver) return fromDriver(renderer, options.driver, options)
  return fromDriver(renderer, sqlClientDriver("postgres", toResult, postgresTransport), options)
}

/** Creates a Postgres-specialized executor from a typed implementation callback. */
export const custom = <
  Error = never,
  Context = never
>(
  execute: <PlanValue extends CoreQuery.Plan.Any>(
    plan: CoreQuery.DialectCompatiblePlan<PlanValue, "postgres">
  ) => Effect.Effect<CoreQuery.ResultRows<PlanValue>, Error, Context>
): CoreExecutor.Executor<"postgres", Error, Context, Error, never, CoreExecutor.Buffered<Error>> =>
  makeCustom("postgres", execute)
