import { isExpressionValue } from "../../internal/query/dsl-runtime.js"
import type { TargetTable } from "../bulk-insert.js"

export const validatedRow = Symbol.for("effect-qb/postgres/Bulk/ValidatedRow")

export const assertValidatedRow = (row: object, table: TargetTable) => {
  if (Reflect.get(row, validatedRow) !== table) throw new TypeError("Expected a row validated for this table")
}

// Bulk rows carry application data. SQL belongs in the statement, where
// the compiler and execution policies can inspect the whole expression.
export const assertBulkValue = (key: string, value: unknown) => {
  if (isExpressionValue(value)) throw new TypeError(`Expected a data value for column '${key}'`)
}
