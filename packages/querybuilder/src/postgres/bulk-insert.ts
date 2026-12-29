import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Query from "../standard/query.js"
import * as Table from "../internal/table.js"
import type * as Plan from "../internal/query/plan.js"
import { readMutationRow } from "../internal/query/mutations.js"
import type { IsUnion, RequiredKeys } from "../internal/query/dsl-source-types.js"
import type { FlatRow } from "../internal/row-decoder.js"
import { normalizePostgresDriverError, type PostgresDriverError } from "./errors/index.js"
import { postgres, type RenderedQuery } from "./renderer.js"
import { runPostgresTransaction } from "./transaction.js"

const postgresParameterLimit = 65_535

export interface InsertManyOptions {
  /** Maximum bind parameters per statement. Defaults to the PostgreSQL protocol limit. */
  readonly maxParameters?: number
}

export interface BulkInsertError {
  readonly _tag: "BulkInsertError"
  readonly reason: "invalid-parameter-limit" | "parameter-limit-exceeded" | "invalid-row"
  readonly rowIndex?: number
  readonly maxParameters: number
  readonly cause?: unknown
}

export type TargetTable = Table.AnyTable<"postgres" | "standard"> & {
  readonly [Table.TypeId]: { readonly kind: "schema" }
}

type Row = Record<string, unknown>
type Rows = readonly [Row, ...Row[]]

// A conditional target needs the required columns of every branch, and
// permits only fields they can all insert. Keep the common case inexpensive.
export type InsertRow<T extends TargetTable> = true extends IsUnion<T>
  ? (T extends unknown ? (row: Table.InsertOf<T>) => void : never) extends (row: infer R extends Row) => void
    ? RequiredKeys<R> extends keyof Table.InsertOf<T> ? Pick<R, keyof R & keyof Table.InsertOf<T>> : never
    : never
  : Table.InsertOf<T>

// A supplied field, including one called toString, must have a SQL value.
// A missing field can expose its inherited method instead.
type SuppliedMethods<Input> = Input extends unknown ? Input & {
  [K in Extract<keyof Input, keyof Object> as K extends RequiredKeys<Input> ? K : never]: Exclude<Input[K], Object[K]>
} : never

// An optional Object method can add a data-only index signature to the
// exported row type. Check the declared keys in that case, as for literals.
type RowKeys<Input, Keys> = Input extends unknown
  ? [Extract<Keys, keyof Object>] extends [never] ? keyof Input
    : keyof { [K in keyof Input as string extends K ? never : number extends K ? never : K]: Input[K] }
  : never

export type BulkColumnConstraint<Input, Keys, Extra = Exclude<RowKeys<Input, Keys>, Keys>> =
  [Extra] extends [never] ? unknown : { readonly __effect_qb_extra_columns__: Extra }

// Compute the union of keys once. Intersecting every literal row with
// a mapped type makes checking a long tuple needlessly expensive.
export type BulkRows<
  Target extends TargetTable, Input extends readonly unknown[], Keys = keyof Table.InsertOf<NoInfer<Target>>
> = Input & BulkColumnConstraint<Input[number], Keys> &
  ([Extract<Keys, keyof Object>] extends [never] ? unknown : readonly SuppliedMethods<Input[number]>[])

interface BatchOptions<E> {
  readonly beforeWrite?: Effect.Effect<void, PostgresDriverError, SqlClient.SqlClient>
  readonly modify?: (plan: Plan.Plan.Any) => Plan.Plan.Any
  readonly receive?: (plan: Plan.Plan.Any, query: RenderedQuery<unknown>, rows: readonly FlatRow[]) => Effect.Effect<void, E>
}

const renderInsert = postgres.render as (plan: Plan.Plan.Any) => RenderedQuery<unknown>
const insertSource = Query.values as (rows: Rows) => Plan.AnyValuesInput

const buildInsert = (table: TargetTable, rows: Rows): Plan.Plan.Any => {
  if (Object.keys(rows[0]).length === 0) return Query.insert(table, {})
  // Each batch has one column set. The normal insert builder retargets every
  // value to its destination column so its encoder still runs.
  const source = insertSource(rows)
  return (Query.from(source) as (plan: Plan.Plan.Any) => Plan.Plan.Any)(Query.insert(table))
}

const bulkError = (reason: BulkInsertError["reason"], maxParameters: number, rowIndex?: number, cause?: unknown): BulkInsertError =>
  ({ _tag: "BulkInsertError", reason, maxParameters, rowIndex, cause })

export const parameterLimit = (options: InsertManyOptions) => {
  const limit = options.maxParameters ?? postgresParameterLimit
  return Number.isSafeInteger(limit) && limit >= 1 && limit <= postgresParameterLimit
    ? limit : bulkError("invalid-parameter-limit", limit)
}

const findInvalidRow = (table: TargetTable, rows: readonly Row[], offset: number): number | undefined => {
  const index = rows.findIndex((row) => {
    try {
      renderInsert(buildInsert(table, [row]))
      return false
    } catch {
      return true
    }
  })
  return index === -1 ? undefined : offset + index
}

const writeBatch = <E>(
  sql: SqlClient.SqlClient,
  table: TargetTable,
  rows: readonly Row[],
  offset: number,
  maxParameters: number,
  options: BatchOptions<E>
): Effect.Effect<void, BulkInsertError | PostgresDriverError | E, SqlClient.SqlClient> =>
  Effect.gen(function*() {
    const [first, ...rest] = rows
    if (first === undefined) return
    const { plan, query } = yield* Effect.try({
      try: () => {
        const insert = buildInsert(table, [first, ...rest])
        const plan = options.modify ? options.modify(insert) : insert
        return { plan, query: renderInsert(plan) }
      },
      catch: (cause) => bulkError("invalid-row", maxParameters, findInvalidRow(table, rows, offset), cause)
    })
    // Count parameters after rendering, including ON CONFLICT and RETURNING.
    if (query.params.length <= maxParameters) {
      if (options.beforeWrite) yield* options.beforeWrite
      const result = yield* sql.unsafe<FlatRow>(query.sql, [...query.params]).pipe(
        Effect.mapError((cause) => normalizePostgresDriverError(cause, query))
      )
      if (options.receive) yield* options.receive(plan, query, result)
      return
    }
    if (rows.length === 1) {
      return yield* Effect.fail(bulkError("parameter-limit-exceeded", maxParameters, offset))
    }
    const middle = Math.floor(rows.length / 2)
    yield* writeBatch(sql, table, rows.slice(0, middle), offset, maxParameters, options)
    yield* writeBatch(sql, table, rows.slice(middle), offset + middle, maxParameters, options)
  })

/** Group consecutive matching column sets without reordering writes. Caller owns the transaction. */
export const writeRows = <E = never>(
  table: TargetTable, rows: readonly Row[], maxParameters: number, offset = 0, options: BatchOptions<E> = {}
) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const declared = table[Table.TypeId].fields
    const fields = Object.keys(declared)
    let batch: Row[] = []
    let batchStart = offset
    let previousColumns = ""
    let capacity = 1
    for (const [index, row] of rows.entries()) {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        return yield* Effect.fail(bulkError("invalid-row", maxParameters, offset + index))
      }
      let values: Row
      try {
        values = readMutationRow(row, fields, true)
        for (const key of Object.keys(values)) {
          if (!Object.hasOwn(declared, key)) throw new TypeError(`Unknown column '${key}'`)
        }
      } catch (cause) {
        return yield* Effect.fail(bulkError("invalid-row", maxParameters, offset + index, cause))
      }
      const columns = Object.keys(values).sort()
      const columnSet = JSON.stringify(columns)
      if (batch.length === 0 || previousColumns !== columnSet || batch.length === capacity) {
        if (batch.length > 0) {
          yield* writeBatch(sql, table, batch, batchStart, maxParameters, options)
        }
        batch = []
        batchStart = offset + index
        previousColumns = columnSet
        capacity = columns.length === 0 ? 1 : Math.max(1, Math.floor(maxParameters / columns.length))
      }
      batch.push(values)
    }
    yield* writeBatch(sql, table, batch, batchStart, maxParameters, options)
  })

/** Inserts rows in order within one transaction. Omitted columns use their defaults. */
export const insertMany = <Target extends TargetTable, const Input extends readonly InsertRow<Target>[]>(
  table: Target,
  rows: BulkRows<Target, Input>,
  options: InsertManyOptions = {}
): Effect.Effect<void, BulkInsertError | PostgresDriverError, SqlClient.SqlClient> => {
  const limit = parameterLimit(options)
  if (typeof limit !== "number") return Effect.fail(limit)
  return rows.length === 0 ? Effect.void : runPostgresTransaction(writeRows(table, rows, limit))
}
