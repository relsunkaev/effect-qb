import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Query from "../standard/query.js"
import * as Table from "../internal/table.js"
import type * as Plan from "../internal/query/plan.js"
import { normalizePostgresDriverError, type PostgresDriverError } from "./errors/index.js"
import { renderPostgresPlan, type PostgresRenderResult } from "./internal/renderer.js"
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

type TargetTable = Table.AnyTable<"postgres" | "standard"> & {
  readonly [Table.TypeId]: { readonly kind: "schema" }
}

type Row = Record<string, unknown>
type Rows = readonly [Row, ...Row[]]
type ExactInsertRow<Target extends TargetTable, Input> = Input extends unknown
  ? Input & Record<Exclude<keyof Input, keyof Table.InsertOf<Target>>, never>
  : never

const renderInsert = renderPostgresPlan as (plan: Plan.Plan.Any) => PostgresRenderResult
const insertSource = Query.values as (rows: Rows) => Plan.AnyValuesInput

const buildInsert = (table: TargetTable, rows: Rows): PostgresRenderResult => {
  if (Object.keys(rows[0]).length === 0) {
    return renderInsert(Query.insert(table, {}))
  }
  // Each batch has one column set. The normal insert builder retargets every
  // value to its destination column so its encoder still runs.
  const source = insertSource(rows)
  const plan = (Query.from(source) as (plan: Plan.Plan.Any) => Plan.Plan.Any)(Query.insert(table))
  return renderInsert(plan)
}

const bulkError = (reason: BulkInsertError["reason"], maxParameters: number, rowIndex?: number, cause?: unknown): BulkInsertError =>
  ({ _tag: "BulkInsertError", reason, maxParameters, rowIndex, cause })

const findInvalidRow = (table: TargetTable, rows: readonly Row[], offset: number): number | undefined => {
  const index = rows.findIndex((row) => {
    try {
      buildInsert(table, [row])
      return false
    } catch {
      return true
    }
  })
  return index === -1 ? undefined : offset + index
}

const writeBatch = (
  sql: SqlClient.SqlClient,
  table: TargetTable,
  rows: readonly Row[],
  offset: number,
  maxParameters: number
): Effect.Effect<void, BulkInsertError | PostgresDriverError> =>
  Effect.gen(function*() {
    const [first, ...rest] = rows
    if (first === undefined) return
    const query = yield* Effect.try({
      try: () => buildInsert(table, [first, ...rest]),
      catch: (cause) => bulkError("invalid-row", maxParameters, findInvalidRow(table, rows, offset), cause)
    })
    if (query.params.length <= maxParameters) {
      yield* sql.unsafe(query.sql, [...query.params]).pipe(
        Effect.mapError((cause) => normalizePostgresDriverError(cause, query))
      )
      return
    }
    if (rows.length === 1) {
      return yield* Effect.fail(bulkError("parameter-limit-exceeded", maxParameters, offset))
    }
    const middle = Math.floor(rows.length / 2)
    yield* writeBatch(sql, table, rows.slice(0, middle), offset, maxParameters)
    yield* writeBatch(sql, table, rows.slice(middle), offset + middle, maxParameters)
  })

/** Inserts rows in order within one transaction. Omitted columns use their defaults. */
export const insertMany = <Target extends TargetTable, Input extends Table.InsertOf<NoInfer<Target>>>(
  table: Target,
  rows: readonly (Input & ExactInsertRow<NoInfer<Target>, Input>)[],
  options: InsertManyOptions = {}
): Effect.Effect<void, BulkInsertError | PostgresDriverError, SqlClient.SqlClient> => {
  const maxParameters = options.maxParameters ?? postgresParameterLimit
  if (!Number.isSafeInteger(maxParameters) || maxParameters < 1 || maxParameters > postgresParameterLimit) {
    return Effect.fail(bulkError("invalid-parameter-limit", maxParameters))
  }
  if (rows.length === 0) return Effect.void

  return runPostgresTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    let batch: Row[] = []
    let batchStart = 0
    let previousColumns = ""
    let capacity = 1
    for (const [index, row] of rows.entries()) {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        return yield* Effect.fail(bulkError("invalid-row", maxParameters, index))
      }
      const values = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
      const columns = Object.keys(values).sort()
      if (columns.some((column) => !Object.hasOwn(table[Table.TypeId].fields, column))) {
        return yield* Effect.fail(bulkError("invalid-row", maxParameters, index))
      }
      const columnSet = JSON.stringify(columns)
      if (batch.length === 0 || previousColumns !== columnSet || batch.length === capacity) {
        if (batch.length > 0) {
          yield* writeBatch(sql, table, batch, batchStart, maxParameters)
        }
        batch = []
        batchStart = index
        previousColumns = columnSet
        capacity = columns.length === 0 ? 1 : Math.max(1, Math.floor(maxParameters / columns.length))
      }
      batch.push(values)
    }
    return yield* writeBatch(sql, table, batch, batchStart, maxParameters)
  }))
}
