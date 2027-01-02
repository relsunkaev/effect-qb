import type { IntegerInRange, IntegerOrder } from "./literal-number.js"
import type { StoredJson } from "./json/storage.js"
import type * as Scalar from "./scalar.js"
import type { VectorMismatch } from "./vector-input.js"

export type StrictInput = {
  readonly __effect_qb_strict_input__: true
}

export const integerBounds = {
  int2: [-32768, 32767],
  int4: [-2147483648, 2147483647],
  smallint: [-32768, 32767],
  mediumint: [-8388608, 8388607],
  tinyint: [-128, 127],
  int: [-2147483648, 2147483647],
  integer: [-2147483648, 2147483647]
} as const

type IntegerKind = keyof typeof integerBounds
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
type Hex = Digit | "a" | "b" | "c" | "d" | "e" | "f"
// Bound literal work independently of declared widths and precision.
// A wider value is checked by the column codec at the input boundary.
type Length<S extends string, Alphabet extends string = string, Count extends 0[] = []> =
  Count["length"] extends 64 ? S extends "" ? 64 : 65 : S extends `${infer H}${infer R}`
    ? H extends Alphabet ? Length<R, Alphabet, [...Count, 0]> : -1
    : Count["length"]

type ValidUuid<S extends string> = S extends "00000000-0000-0000-0000-000000000000" | "ffffffff-ffff-ffff-ffff-ffffffffffff"
  ? true
  : S extends `${infer A}-${infer B}-${infer C}-${infer D}-${infer E}`
    ? [Length<A, Hex>, Length<B, Hex>, Length<C, Hex>, Length<D, Hex>, Length<E, Hex>] extends [8, 4, 4, 4, 12]
      ? C extends `${Exclude<Digit, "0" | "9">}${string}` ? D extends `${"8" | "9" | "a" | "b"}${string}` ? true : false : false
      : false
    : false

type Month = `0${Exclude<Digit, "0">}` | "10" | "11" | "12"
type Day = `0${Exclude<Digit, "0">}` | `${"1" | "2"}${Digit}` | "30" | "31"
type Hour = `${"0" | "1"}${Digit}` | "20" | "21" | "22" | "23"
type Minute = `${"0" | "1" | "2" | "3" | "4" | "5"}${Digit}`
type MultipleOfFour = `${"0" | "2" | "4" | "6" | "8"}${"0" | "4" | "8"}` | `${"1" | "3" | "5" | "7" | "9"}${"2" | "6"}`
type LeapYear<Y extends string> = Y extends `${infer Century}00` ? Century extends MultipleOfFour ? true : false :
  Y extends `${string}${MultipleOfFour}` ? true : false
type ValidDate<S extends string> = S extends `${infer Y}-${infer M}-${infer D}`
  ? [Length<Y, Digit>, M, D] extends [4, Month, Day]
    ? D extends "31" ? M extends "02" | "04" | "06" | "09" | "11" ? false : true
      : D extends "30" ? M extends "02" ? false : true
      : [M, D] extends ["02", "29"] ? LeapYear<Y> : true
    : false
  : false
type ValidTime<S extends string> = S extends `${infer H}:${infer M}:${infer Sec}`
  ? [H, M] extends [Hour, Minute]
    ? Sec extends Minute ? true : Sec extends `${Minute}.${infer F}` ? Length<F, Digit> extends -1 | 0 ? false : true : false
    : false
  : false
type ValidOffsetTime<S extends string> = S extends `${infer T}Z` ? ValidTime<T> :
  S extends `${infer T}${"+" | "-"}${infer H}:${infer M}` ? [H, M] extends [Hour, Minute] ? ValidTime<T> : false : false

type Unsigned<S extends string> = S extends `-${infer R}` ? R : S
type Whole<S extends string> = S extends "0" ? true :
  S extends `${Exclude<Digit, "0">}${string}` ? Length<S, Digit> extends -1 ? false : true : false
type Padding<N extends number, A extends 0[] = []> =
  A["length"] extends N | 64 ? A : Padding<N, [...A, 0]>

// Numeric(p, -s) stores multiples of 10^s. Numeric(p, s) with s > p
// instead requires s - p leading zeros in the fraction.
type WholeMultiple<W extends string, P extends number, S extends number, A extends 0[] = []> =
  A["length"] extends S ? IntegerOrder<Length<W>, P> extends 1 ? false : true :
  A["length"] extends 64 ? true :
  W extends `${infer Rest}0` ? WholeMultiple<Rest, P, S, [...A, 0]> : false
type TinyFraction<F extends string, S extends number, A extends 0[]> =
  A["length"] extends S | 64 ? true :
  F extends `0${infer Rest}` ? TinyFraction<Rest, S, [...A, 0]> : false

type DecimalSize<Db, W extends string, F extends string> =
  Db extends { readonly inputPrecision: infer P extends number; readonly inputScale: infer Scale extends number }
    ? number extends P | Scale ? true :
      [W, F] extends ["0", ""] ? true :
      `${Scale}` extends `-${infer S extends number}` ? F extends "" ? WholeMultiple<W, P, S> : false :
      IntegerOrder<Length<F>, Scale> extends 1 ? false :
      W extends "0" ? IntegerOrder<Scale, P> extends 1 ? TinyFraction<F, Scale, Padding<P>> : true :
      IntegerOrder<Scale, P> extends -1 ? IntegerOrder<Length<W, string, Padding<Scale>>, P> extends 1 ? false : true : false
    : true
type Decimal<Db, S extends string> = S extends "-0" ? false : Unsigned<S> extends `${infer W}.${infer F}`
  ? Whole<W> extends true ? F extends `${string}0` ? false :
    Length<F, Digit> extends -1 | 0 ? false : DecimalSize<Db, W, F> : false
  : Whole<Unsigned<S>> extends true ? DecimalSize<Db, Unsigned<S>, ""> : false

type StringFits<Db, Kind, S extends string> = {} extends Record<S, never> ? true :
  Kind extends "uuid" ? ValidUuid<Lowercase<S>> :
  Kind extends "date" ? ValidDate<S> :
  Kind extends "time" ? ValidTime<S> :
  Kind extends "timetz" ? ValidOffsetTime<S> :
  Kind extends "datetime" | "timestamp" | "timestamptz"
    ? S extends `${infer D}T${infer T}` ? ValidDate<D> extends true
      ? Kind extends "timestamptz" ? ValidOffsetTime<T> : ValidTime<T> : false : false :
  Kind extends "int8" | "bigint" ? S extends `${bigint}` ? S extends "-0" ? false :
    IntegerInRange<S, -9223372036854775808n, 9223372036854775807n> : false :
  Kind extends "decimal" | "numeric" ? Decimal<Db, S> :
  Db extends { readonly inputLength: infer N extends number }
    ? IntegerOrder<Length<S>, N> extends 1 ? false : true : true

type NumericFits<Db, K extends IntegerKind, N extends number> =
  Db extends { readonly dialect: "standard" | "sqlite" }
    ? Db extends StrictInput ? IntegerInRange<N, -2147483648, 2147483647> :
      IntegerInRange<N, -9007199254740991, 9007199254740991>
    : IntegerInRange<N, typeof integerBounds[K][0], typeof integerBounds[K][1]>

type ScalarFits<Db, Kind, Value> = Value extends number
  ? Kind extends IntegerKind ? NumericFits<Db, Kind, Value> : true
  : Value extends string ? Db extends StrictInput | { readonly inputLength: number } ? StringFits<Db, Kind, Value> : true
  : true

export type FieldInputMismatch<Db, Value> = Db extends { readonly extension: "vector" } ? VectorMismatch<Db, Value> :
  Db extends StoredJson<unknown> ? never :
  Db extends { readonly kind: infer K extends string }
    ? string extends K ? never : false extends ScalarFits<Db, K, Value> ? Value : never
    : never

// The public statement input remains the application type. Carry only
// metadata needed to validate the supplied literal at bind and execution.
type WitnessKeys = "kind" | "dialect" | "inputLength" | "inputPrecision" | "inputScale" |
  "__effect_qb_strict_input__" | "extension" | "dimensions"
type AnnotatedDb = StrictInput | { readonly extension: "vector" } | { readonly inputLength: number } |
  { readonly kind: IntegerKind }
export type FieldInput<Value, Db> = Db extends AnnotatedDb ? Value extends null | undefined ? Value : Value & {
    readonly __effect_qb_input__?: readonly [Value, { readonly [K in keyof Db & WitnessKeys]: Db[K] }]
  } : Value

type Marker<Field> = "__effect_qb_input__" extends keyof Field ? NonNullable<Field["__effect_qb_input__"]> : never

export type InputValue<Field> = Field extends unknown
  ? [Marker<Field>] extends [never] ? Field :
    Marker<Field> extends readonly [infer Value, unknown] ? Value : Field
  : never

type FieldType<Field> = Field extends Scalar.Any ? Scalar.DbTypeOf<Field> :
  Marker<Field> extends infer M ? M extends readonly [unknown, infer Db] ? Db : never : never

type InvalidFields<Fields, Row> = Row extends unknown ? {
  [K in keyof Fields & keyof Row]: FieldInputMismatch<FieldType<Fields[K]>, Row[K]>
}[keyof Fields & keyof Row] : never

export type CheckInputRow<Fields, Row> =
  [InvalidFields<Fields, Row>] extends [never] ? unknown : { readonly __effect_qb_error__: "Invalid field input" }

// Prove a whole column of integer literals fits before distributing over
// the rows. A value shorter than the first possible boundary (3 digits
// for tinyint, 5 for int2, 7 for mediumint, 10 for int4) always fits.
// The trailing string accepts any remaining digits, including leading zeros.
type ThreeDigits = `${number}${number}${number}`
type FiveDigits = `${ThreeDigits}${number}${number}`
type BoundaryDigits<Kind> = Kind extends "tinyint" ? ThreeDigits :
  Kind extends "smallint" | "int2" ? FiveDigits :
  Kind extends "mediumint" ? `${FiveDigits}${number}${number}` : `${FiveDigits}${FiveDigits}`
type FitsByLength<Value, Kind, Wide extends string = `${BoundaryDigits<Kind>}${string}`> =
  [Value] extends [infer N extends number]
    ? `${N}` extends `${bigint}`
      ? [`${N}` & (Wide | `-${Wide}`)] extends [never] ? true : false
      : false
    : false

type SimpleColumn<Db, Key, Row> =
  Db extends StrictInput | { readonly extension: "vector" } | { readonly inputLength: number } ? false :
  Db extends { readonly kind: infer Kind } ? Kind extends IntegerKind
    ? Key extends keyof Row ? FitsByLength<Row[Key], Kind> : false
    : true
  : false

// Keep the per-row check for mixed shapes, widened numbers, values at
// the boundary and columns with additional input constraints.
export type CheckBatchInput<Fields, Row> = false extends {
  [K in keyof Fields]: SimpleColumn<FieldType<Fields[K]>, K, Row>
}[keyof Fields] ? CheckInputRow<Fields, Row> : unknown
