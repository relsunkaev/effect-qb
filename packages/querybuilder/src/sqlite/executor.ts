import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"
import * as Stream from "effect/Stream"

import * as CoreExecutor from "../internal/executor.js"
import type { ErrorFor } from "../internal/execution/contract.js"
import { driverExecutor, driverFor, type DialectDriver } from "../internal/execution/driver.js"
import * as RowDecoder from "../internal/row-decoder.js"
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
export const formatRowDecodeError = RowDecoder.formatRowDecodeError
export type Driver<Error = never, Context = never> = CoreExecutor.Driver<"sqlite", Error, Context>
export type Executor<Error = never, Context = never> = CoreExecutor.Executor<"sqlite", Error, Context>
export type Renderer = CoreRenderer.Renderer<"sqlite">
export type ValueMappings = Expression.DriverValueMappingsFor<SqliteDatatypeKind | "uuid", SqliteDatatypeFamily | "uuid">
/** Optional renderer / driver overrides for the standard SQLite executor pipeline. */
export interface MakeOptions<Error = never, Context = never> {
  readonly renderer?: Renderer
  readonly driver?: Driver<Error, Context>
  readonly driverMode?: RowDecoder.DriverMode
  /** Retain rejected values in schema issues for local debugging. */
  readonly reportInput?: boolean
  /** Mappings for the default renderer. Explicit renderers and compiled statements carry their own. */
  readonly valueMappings?: ValueMappings
}
/** Standard composed error shape for SQLite executors. */
export type SqliteExecutorError = SqliteDriverError | RowDecodeError | CoreExecutor.CompileError
/** Read-query error surface emitted by built-in SQLite executors. */
export type SqliteQueryError<PlanValue extends CoreQuery.Plan.Any> =
  ErrorFor<PlanValue, SqliteReadQueryError | RowDecodeError | CoreExecutor.CompileError, SqliteExecutorError>

export {
  readOnly, requireMutationFilter, withObserver, withPolicy, withTracing,
  ParameterEncodingError, QueryRenderError, UnsupportedCapabilityError,
  type ExecutionEvent, type ExecutionObserver, type ExecutionPolicy, type QueryPolicyError
} from "../internal/executor.js"

/** Pipeable execution cardinality helpers. */
export const atMostOne = CoreExecutor.atMostOne
export const exactlyOne = CoreExecutor.exactlyOne
export const nonEmpty = CoreExecutor.nonEmpty

/** Runs an effect within the ambient SQLite SQL transaction service. */
export const withTransaction = CoreExecutor.withTransaction

/** SQLite executor whose error channel narrows based on the query plan. */
export interface QueryExecutor<Context = never> extends CoreExecutor.Executor<
  "sqlite", SqliteExecutorError, Context, SqliteReadQueryError | RowDecodeError | CoreExecutor.CompileError,
  undefined
> {}

/**
 * Creates the standard SQLite executor pipeline.
 *
 * By default this uses the built-in SQLite renderer plus the ambient
 * `effect/sql` `SqlClient`. Advanced callers can override the renderer,
 * driver, or both.
 */
export function make<Error = never, Context = never>(
  options: MakeOptions<Error, Context> & { readonly driver: Driver<Error, Context> }
): QueryExecutor<Context>
export function make<Error = never, Context = never>(
  options?: MakeOptions<Error, Context>
): QueryExecutor<SqlClient.SqlClient | Context>
export function make<Error = never, Context = never>(
  options: MakeOptions<Error, Context> = {}
): QueryExecutor<SqlClient.SqlClient | Context> {
  const renderer = options.renderer ?? CoreRenderer.makeTrusted(
    "sqlite",
    (plan) => renderSqlitePlan(plan, { valueMappings: options.valueMappings })
  )
  if (options.driver) return fromDriver(renderer, options.driver, options)
  return fromDriver(renderer, sqlClientDriver(), options)
}

/** Creates a SQLite-specialized executor from a typed implementation callback. */
export const custom = <
  Error = never,
  Context = never
>(
  execute: <PlanValue extends CoreQuery.Plan.Any>(
    plan: CoreQuery.DialectCompatiblePlan<PlanValue, "sqlite">
  ) => Effect.Effect<CoreQuery.ResultRows<PlanValue>, Error, Context>
): Executor<Error, Context> =>
  CoreExecutor.make("sqlite", execute)

/** Constructs a SQLite-specialized SQL driver. */
export const driver: DialectDriver<"sqlite"> = driverFor("sqlite")

const fromDriver = <Error, Context>(
  renderer: Renderer,
  driver: Driver<Error, Context>,
  decode: RowDecoder.DecodeOptions
): QueryExecutor<Context> => driverExecutor(renderer, driver, {
  decode,
  normalize(error, rendered, write) {
    const normalized = normalizeSqliteDriverError(error, rendered)
    return write ? normalized : narrowSqliteDriverErrorForReadQuery(normalized)
  }
})

const executeSql = (query: CoreRenderer.RenderedQuery<unknown, "sqlite">) =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => sql.unsafe<FlatRow>(query.sql, [...query.params]))
  )

const sqlClientDriver = (): Driver<SqlError.SqlError, SqlClient.SqlClient> =>
  driver({
    execute: executeSql,
    // SQLite reads are buffered; this does not acquire a streaming cursor.
    stream: (query) => executeSql(query).pipe(Stream.fromIterableEffect)
  })
