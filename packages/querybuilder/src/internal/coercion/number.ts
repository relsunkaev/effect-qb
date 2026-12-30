import * as ExpressionAst from "../expression-ast.js"
import type { IntegerInRange } from "../literal-number.js"

export type LiteralNumber<Value> = Value extends number ? Value :
  Value extends { readonly [ExpressionAst.TypeId]: ExpressionAst.LiteralNode<infer N extends number> } ? N : never

export const literalNumber = (value: unknown): number | undefined => {
  if (typeof value === "number") return value
  const node = (value as { readonly [ExpressionAst.TypeId]?: ExpressionAst.Any } | null)?.[ExpressionAst.TypeId]
  return node?.kind === "literal" && typeof node.value === "number" ? node.value : undefined
}

// JavaScript number inputs beyond the safe integer range have already lost
// information. Use a string and an explicit exact-numeric witness for those.
const int4 = [-2147483648, 2147483647] as const
const bounds = {
  tinyint: [-128, 127],
  int2: [-32768, 32767],
  smallint: [-32768, 32767],
  mediumint: [-8388608, 8388607],
  int: int4,
  integer: int4,
  int4,
  int8: [-9007199254740991, 9007199254740991],
  bigint: [-9007199254740991, 9007199254740991]
} as const

type Bounds = typeof bounds
export type FitsInteger<N extends number, Kind extends string> =
  Kind extends keyof Bounds ? IntegerInRange<N, Bounds[Kind][0], Bounds[Kind][1]> : false

export const fitsInteger = (n: number, kind: string): boolean => {
  if (!Number.isInteger(n) || !Object.hasOwn(bounds, kind)) return false
  const [min, max] = bounds[kind as keyof Bounds]
  return min <= n && n <= max
}

// A binary32 has 24 significant bits. Beyond 2^24, consecutive odd
// integers no longer fit. For short decimal fractions the only possible
// exact endings are multiples of 1/2, 1/4 or 1/8. Leave longer decimal
// representations and dynamic values to Math.fround.
type ShortFractionLoss<Fraction extends string> =
  Fraction extends "5" | "25" | "75" | "125" | "375" | "625" | "875" ? false
    : Fraction extends `${infer _A}${infer _B}${infer _C}${infer Rest}` ? Rest extends "" ? true : false
    : true

type Float4Loss<N extends number> =
  N extends unknown ? `${N}` extends `${bigint}.${infer Fraction}`
    ? ShortFractionLoss<Fraction>
    : `${N}` extends `${bigint}` & `${string}${1 | 3 | 5 | 7 | 9}`
      ? IntegerInRange<N, -16777216, 16777216> extends true ? false : true
      : false : never

export type LosslessInput<Value, Kind extends string> =
  Kind extends keyof Bounds
    ? FitsInteger<LiteralNumber<Value>, Kind> extends true ? unknown
      : { readonly __effect_qb_error__: "effect-qb: literal does not fit the target integer type" }
    : Kind extends "float4"
      ? true extends Float4Loss<LiteralNumber<Value>>
        ? { readonly __effect_qb_error__: "effect-qb: literal loses precision in float4" }
        : unknown
      : unknown

export const assertLossless = (value: unknown, kind: string) => {
  const n = literalNumber(value)
  if (n === undefined) return
  if (!Number.isFinite(n) || (Object.hasOwn(bounds, kind) && !fitsInteger(n, kind)) ||
    (kind === "float4" && Math.fround(n) !== n)) {
    throw new RangeError(`Literal loses precision when converted to ${kind}`)
  }
}
