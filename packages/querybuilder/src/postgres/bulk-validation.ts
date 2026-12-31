import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import type { CheckInputRow } from "../internal/field-input.js"
import { readMutationRow } from "../internal/query/mutations.js"
import * as Table from "../internal/table-state.js"
import type { BulkColumnConstraint, InsertRow, TargetTable, ValidatedRow } from "./bulk-insert.js"
import { validatedRow } from "./internal/bulk-row.js"

// A stream's input is structurally assignable, even with extra properties.
// Explicitly forbid generated fields, including identity-always columns.
type FieldNames<T extends TargetTable> = T extends unknown ? keyof T[typeof Table.TypeId]["fields"] : never
export type SinkRow<T extends TargetTable> = InsertRow<T> & {
  readonly [K in Exclude<FieldNames<T>, keyof Table.InsertOf<T>>]?: never
}

export interface BulkRowError {
  readonly _tag: "BulkRowError"
  readonly rowIndex: number
  readonly cause: unknown
}

/** Check and snapshot the producer's columns before widening its type.
 * Use the same table instance at the sink, which still encodes values at write time. */
export const validateRows = <T extends TargetTable>(table: T) => {
  const fields = table[Table.TypeId].fields
  const keys = Object.keys(fields)
  const required = keys.filter(key => {
    const { generated, nullable, hasDefault } = fields[key]!.metadata
    return !generated && !nullable && !hasDefault
  })
  return <Input extends SinkRow<T>, E, R>(
    source: Stream.Stream<Input, E, R> & BulkColumnConstraint<Input, keyof SinkRow<T>>
    & NoInfer<CheckInputRow<T[typeof Table.TypeId]["fields"], Input>>
  ): Stream.Stream<ValidatedRow<T, Input>, E | BulkRowError, R> =>
    Stream.mapEffect(source, (row, rowIndex) => Effect.try({
      try: () => {
        if (row === null || typeof row !== "object" || Array.isArray(row)) throw new TypeError("Expected an insert row")
        const values = { ...readMutationRow(row, keys) }
        for (const key of Object.keys(values)) {
          if (!Object.hasOwn(fields, key)) throw new TypeError(`Unknown column '${key}'`)
          if (fields[key]!.metadata.generated) throw new TypeError(`Cannot write to generated column '${key}'`)
        }
        for (const key of required) {
          if (!Object.hasOwn(values, key) || values[key] === undefined) throw new TypeError(`Missing required column '${key}'`)
        }
        Object.defineProperty(values, validatedRow, { value: table })
        return Object.freeze(values) as ValidatedRow<T, Input>
      },
      catch: (cause): BulkRowError => ({ _tag: "BulkRowError", rowIndex, cause })
    }))
}
