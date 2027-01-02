// Compare canonical decimal integers by length, breaking ties at the first
// differing digit. Stop after 19 digits (signed bigint), never at the value.
type Order = -1 | 0 | 1
type MagnitudeOrder<A extends string, B extends string, First extends Order = 0, Count extends string = ""> =
  A extends `${infer X}${infer TailA}`
    ? B extends `${infer Y}${infer TailB}`
      ? Count extends "..................." ? Order
        : MagnitudeOrder<TailA, TailB, First extends 0
            ? X extends Y ? 0 : "0123456789" extends `${string}${X}${string}${Y}${string}` ? -1 : 1
            : First, `${Count}.`>
      : 1
    : B extends "" ? First : -1

type Integer = number | bigint | `${bigint}`

type Decimal<Value extends Integer> = Value extends "-0" ? "0" : `${Value}`
type DecimalOrder<A extends string, B extends string> =
  A extends `-${infer X}`
    ? B extends `-${infer Y}` ? MagnitudeOrder<Y, X> : -1
    : B extends `-${string}` ? 1 : MagnitudeOrder<A, B>

/** Unknown operands admit every ordering. Compare literals only after checking integer format. */
export type IntegerOrder<A extends Integer, B extends Integer> =
  {} extends Record<`${A}`, never> ? Order : {} extends Record<`${B}`, never> ? Order
    : DecimalOrder<Decimal<A>, Decimal<B>>

type IsBoundedInteger<N extends Integer, Low extends Integer, High extends Integer> =
  N extends unknown ? {} extends Record<`${N}`, never> ? true
    : `${N}` extends `${bigint}`
      ? `${N}` extends `${string}${"x" | "X" | "o" | "O" | "b" | "B"}${string}` ? false
        : IntegerOrder<N, Low> extends -1 ? false : IntegerOrder<N, High> extends 1 ? false : true
      : false : never

/** Reject even one invalid member of a union. Dynamic values still need the runtime check. */
export type IntegerInRange<N extends Integer, Low extends Integer, High extends Integer> =
  false extends IsBoundedInteger<N, Low, High> ? false : true

type WithinMagnitude<Value extends string, Max extends number> =
  Value extends `${string}e-${string}` ? true
    : Value extends `${string}e+${string}` ? false
    : Value extends `${infer Whole}.${string}` ? MagnitudeOrder<Whole, `${Max}`> extends -1 ? true : false
    : MagnitudeOrder<Value, `${Max}`> extends 1 ? false : true

type IsBoundedNumber<N extends number, Max extends number, Signed extends boolean> =
  N extends unknown ? {} extends Record<`${N}`, never> ? true
    : `${N}` extends `-${infer Absolute}` ? Signed extends true ? WithinMagnitude<Absolute, Max> : false
    : WithinMagnitude<`${N}`, Max> : never

/** Inclusive positive integer bound, allowing fractions and optionally negative values. */
export type BoundedNumber<N extends number, Max extends number, Signed extends boolean = false> =
  N & (false extends IsBoundedNumber<NoInfer<N>, Max, Signed> ? never : unknown)
