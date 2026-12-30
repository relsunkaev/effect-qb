import type { TargetTable } from "../bulk-insert.js"

export const validatedRow = Symbol.for("effect-qb/postgres/Bulk/ValidatedRow")

export const assertValidatedRow = (row: object, table: TargetTable) => {
  if (Reflect.get(row, validatedRow) !== table) throw new TypeError("Expected a row validated for this table")
}
