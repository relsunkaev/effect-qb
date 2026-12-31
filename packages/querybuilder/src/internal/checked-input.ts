import type * as Brand from "effect/Brand"
import * as Schema from "effect/Schema"
import {
  type AnyColumnDefinition,
  ColumnTypeId,
  type SelectType,
  remapColumnDefinition
} from "./column-state.js"
import { integerBounds, type FieldInputMismatch, type StrictInput } from "./field-input.js"
import type * as Scalar from "./scalar.js"

type Db<C extends AnyColumnDefinition> = C[typeof ColumnTypeId]["dbType"]
type Label<D extends Scalar.DbType.Any> =
  D extends { readonly inputLength: infer N extends number } ? `${D["kind"]}(${N})` :
  D extends { readonly inputPrecision: infer P extends number; readonly inputScale: infer S extends number }
    ? `${D["kind"]}(${P},${S})` : D["kind"]

/** Validated application value, retaining nullability and any schema refinements. */
export type CheckedValue<C extends AnyColumnDefinition> =
  NonNullable<SelectType<C>> & Brand.Brand<`effect-qb/input/${Label<Db<C>>}`> | Extract<SelectType<C>, null>

type Candidate<C extends AnyColumnDefinition> =
  NonNullable<SelectType<C>> extends string ? string | Extract<SelectType<C>, null> : SelectType<C>

const fits = (db: Scalar.DbType.Any, value: unknown): boolean => {
  if (typeof value === "number" && Object.hasOwn(integerBounds, db.kind)) {
    const [low, high] = integerBounds[db.kind as keyof typeof integerBounds]
    return Number.isInteger(value) && value >= low && value <= high
  }
  if (typeof value !== "string") return true
  if (db.kind === "int8" || db.kind === "bigint") {
    if (!/^-?\d+$/.test(value)) return false
    const n = BigInt(value)
    return n >= -9223372036854775808n && n <= 9223372036854775807n
  }
  if ("inputPrecision" in db && "inputScale" in db) {
    const precision = Number(db.inputPrecision)
    const scale = Number(db.inputScale)
    const [integer = "0", fraction = ""] = value.replace(/^-/, "").split(".")
    if (value === "0") return true
    if (scale < 0) return !fraction && integer.length <= precision - scale &&
      integer.length >= -scale && integer.slice(scale).split("").every(d => d === "0")
    if (fraction.length > scale) return false
    if (scale > precision) return integer === "0" && /^0*$/.test(fraction.slice(0, scale - precision))
    return integer === "0" || integer.length <= precision - scale
  }
  return true
}

/**
 * Validate an input through the column codec and reject numeric overflow
 * or rounding before passing the branded result to a literal or write.
 */
export const checkValue = <C extends AnyColumnDefinition, const V extends Candidate<NoInfer<C>>>(
  column: C,
  value: V & ([FieldInputMismatch<Db<C> & StrictInput, NoInfer<V>>] extends [never] ? unknown : never)
): CheckedValue<C> => {
  if (value !== null || !column.metadata.nullable) {
    const encoded = Schema.encodeUnknownSync(column.schema as Schema.Codec<unknown, unknown>)(value)
    if (!fits(column.metadata.dbType, encoded)) throw new RangeError(`Input does not fit ${column.metadata.ddlType ?? column.metadata.dbType.kind}`)
  }
  return value as CheckedValue<C>
}

/** A column whose input codec and literal types reject unrepresentable values. */
export type StrictColumn<C extends AnyColumnDefinition> = C & {
  readonly [ColumnTypeId]: { readonly dbType: StrictInput }
  readonly [Scalar.TypeId]: { readonly dbType: StrictInput }
  readonly metadata: { readonly dbType: StrictInput }
}

/** Opt into exact numeric input and literal-format checks for this column. */
export const strictInput = <C extends AnyColumnDefinition>(column: C): StrictColumn<C> => {
  const dbType = { ...column.metadata.dbType, __effect_qb_strict_input__: true as const }
  return remapColumnDefinition(column, {
    metadata: { ...column.metadata, dbType },
    schema: column.schema.check(Schema.makeFilter(value => fits(dbType, value) || `Input does not fit ${column.metadata.ddlType ?? dbType.kind}`))
  }) as StrictColumn<C>
}
