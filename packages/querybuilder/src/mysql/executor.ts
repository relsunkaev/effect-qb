import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"

import * as CoreExecutor from "../internal/executor.js"
import type { ErrorFor } from "../internal/execution/contract.js"
import { driverExecutor, driverFor, type DialectDriver } from "../internal/execution/driver.js"
import * as RowDecoder from "../internal/row-decoder.js"
import type * as CoreQuery from "../internal/query/plan.js"
import * as CoreRenderer from "../internal/renderer.js"
import type * as Expression from "../internal/scalar.js"
import type { MysqlDatatypeFamily, MysqlDatatypeKind } from "./datatypes/spec.js"
import { renderMysqlPlan } from "./internal/renderer.js"
import {
  narrowMysqlDriverErrorForReadQuery,
  normalizeMysqlDriverError,
  type MysqlDriverError,
  type MysqlReadQueryError
} from "./errors/index.js"

/** MySQL-specialized flat row returned by SQL drivers. */
export type FlatRow = RowDecoder.FlatRow
/** Runtime decode failure raised after SQL execution but before row remapping. */
export type RowDecodeError = RowDecoder.RowDecodeError
/** Safe by default; input reporting is an explicit debugging opt-in. */
export const formatRowDecodeError = RowDecoder.formatRowDecodeError
/** MySQL-specialized rendered-query driver. */
export type Driver<Error = never, Context = never> = CoreExecutor.Driver<"mysql", Error, Context>
/** MySQL-specialized executor contract. */
export type Executor<Error = never, Context = never> = CoreExecutor.Executor<"mysql", Error, Context>
/** MySQL-specialized renderer contract. */
export type Renderer = CoreRenderer.Renderer<"mysql">
export type ValueMappings = Expression.DriverValueMappingsFor<MysqlDatatypeKind | "uuid", MysqlDatatypeFamily | "uuid">
/** MySQL EXPLAIN options. ANALYZE always uses TREE output. */
export type ExplainOptions =
  | {
      readonly analyze?: false
      readonly format?: "text" | "json"
    }
  | {
      readonly analyze: true
      readonly format?: "text"
    }
/** Optional renderer / driver overrides for the standard MySQL executor pipeline. */
export interface MakeOptions<Error = never, Context = never> {
  readonly renderer?: Renderer
  readonly driver?: Driver<Error, Context>
  readonly driverMode?: RowDecoder.DriverMode
  /** Retain rejected values in schema issues for local debugging. */
  readonly reportInput?: boolean
  /** Mappings for the default renderer. Explicit renderers and compiled statements carry their own. */
  readonly valueMappings?: ValueMappings
}
/** Standard composed error shape for MySQL executors. */
export type MysqlExecutorError = MysqlDriverError | RowDecodeError | CoreExecutor.CompileError
/** Read-query error surface emitted by built-in MySQL executors. */
export type MysqlQueryError<PlanValue extends CoreQuery.Plan.Any> =
  ErrorFor<PlanValue, MysqlReadQueryError | RowDecodeError | CoreExecutor.CompileError, MysqlExecutorError>

export {
  readOnly, requireMutationFilter, withObserver, withPolicy, withTracing,
  ParameterEncodingError, QueryRenderError, UnsupportedCapabilityError,
  type ExecutionEvent, type ExecutionObserver, type ExecutionPolicy, type QueryPolicyError
} from "../internal/executor.js"

/** Pipeable execution cardinality helpers. */
export const atMostOne = CoreExecutor.atMostOne
export const exactlyOne = CoreExecutor.exactlyOne
export const nonEmpty = CoreExecutor.nonEmpty

/** Runs an effect within the ambient MySQL SQL transaction service. */
export const withTransaction = CoreExecutor.withTransaction

/** MySQL executor whose error channel narrows based on the query plan. */
export interface QueryExecutor<Context = never> extends CoreExecutor.Executor<
  "mysql", MysqlExecutorError, Context, MysqlReadQueryError | RowDecodeError | CoreExecutor.CompileError,
  ExplainOptions
> {}

/** Constructs a MySQL-specialized SQL driver. */
export const driver: DialectDriver<"mysql"> = driverFor("mysql")

const fromDriver = <Error, Context>(
  renderer: Renderer,
  driver: Driver<Error, Context>,
  decode: RowDecoder.DecodeOptions
): QueryExecutor<Context> => driverExecutor(renderer, driver, {
  decode,
  normalize(error, rendered, write) {
    const normalized = normalizeMysqlDriverError(error, rendered)
    return write ? normalized : narrowMysqlDriverErrorForReadQuery(normalized)
  }
})

const sqlClientDriver = (): Driver<SqlError.SqlError, SqlClient.SqlClient> =>
  driver({
    execute: (query) =>
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        sql.unsafe<FlatRow>(query.sql, [...query.params])),
    executeResult: (query) =>
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        Effect.map(sql.unsafe<FlatRow>(query.sql, [...query.params]).raw, (raw) => {
          if (Array.isArray(raw)) {
            return { rows: raw as ReadonlyArray<FlatRow> }
          }
          const header = raw as {
            readonly affectedRows?: number
            readonly insertId?: number | string
          } | null
          return {
            rows: [],
            ...(typeof header?.affectedRows === "number" ? { affectedRows: header.affectedRows } : {}),
            ...(header?.insertId === undefined ? {} : { insertId: header.insertId })
          }
        })),
    stream: (query) =>
      CoreExecutor.streamFromSqlClient(query)
  })

/**
 * Creates the standard MySQL executor pipeline.
 *
 * By default this uses the built-in MySQL renderer plus the ambient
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
    "mysql",
    (plan) => renderMysqlPlan(plan, { valueMappings: options.valueMappings })
  )
  if (options.driver) return fromDriver(renderer, options.driver, options)
  return fromDriver(renderer, sqlClientDriver(), options)
}

/** Creates a MySQL-specialized executor from a typed implementation callback. */
export const custom = <
  Error = never,
  Context = never
>(
  execute: <PlanValue extends CoreQuery.Plan.Any>(
    plan: CoreQuery.DialectCompatiblePlan<PlanValue, "mysql">
  ) => Effect.Effect<CoreQuery.ResultRows<PlanValue>, Error, Context>
): Executor<Error, Context> =>
  CoreExecutor.make("mysql", execute)
