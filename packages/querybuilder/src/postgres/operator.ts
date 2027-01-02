import { identifier } from "../internal/fragment.js"
import type { IdentifierInput } from "./internal/schema-identifier.js"
import {
  routine, type IfOptional, type PgType, type ResultNullability, type Routine,
  type RoutineArgs, type RoutineOptions, type SignatureCheck, type Volatility
} from "./internal/routine.js"

type Special = "~" | "!" | "@" | "#" | "%" | "^" | "&" | "|" | "`" | "?"
type OperatorToken<Value extends string> =
  Value extends `${infer Head}${infer Tail}`
    ? Head extends Special | "+" | "-" | "*" | "/" | "<" | ">" | "=" ? OperatorToken<Tail> : false
    : true
type IsOperator<Value extends string> =
  Value extends `${string}${"--" | "/*" | "*/"}${string}` ? false
    : {} extends Record<Value, never> ? true
    : Value extends IdentifierInput<Value>
      ? Value extends "+" | "-" ? true
        : Value extends `${string}${"+" | "-"}`
          ? Value extends `${string}${Special}${string}` ? OperatorToken<Value> : false
          : OperatorToken<Value>
      : false

/** Define an infix operator. The operator is a single token, never a SQL fragment. */
export function binary<
  const Operator extends string, Left extends PgType, Right extends PgType, Result extends PgType,
  Mode extends ResultNullability = "maybe", ReadOnly extends boolean = false, SqlSchema extends string = "",
  const Extension extends string = string, const Version extends string = string, V extends Volatility = Volatility,
  const Versions extends readonly string[] = readonly string[], const Flags = {}
>(...args: RoutineArgs<RoutineOptions<SqlSchema, Extension, Version, V> & {
  readonly supportedVersions?: Versions
  readonly operator: Operator & (false extends IsOperator<NoInfer<Operator>> ? never : unknown)
  readonly left: Left
  readonly right: Right
  readonly result: Result
  readonly nullability?: Mode
  readonly readOnly?: ReadOnly
} & NoInfer<SignatureCheck<Left | Right | Result, Extension, SqlSchema, Version, Versions>>, Flags>):
  Routine<readonly [Left, Right], Result, Mode | IfOptional<Flags, "nullability">, false,
    ReadOnly | IfOptional<Flags, "readOnly">, Operator, SqlSchema, Extension, Version,
    V | IfOptional<Flags, "volatility">>
export function binary(options: Parameters<typeof binary>[0]) {
  const op = options.operator
  if (typeof op !== "string" || !/^[+*/<>=~!@#%^&|`?-]{1,63}$/.test(op) || /--|\/\*|\*\//.test(op) ||
    (op.length > 1 && /[+-]$/.test(op) && !/[~!@#%^&|`?]/.test(op))) {
    throw new TypeError("Expected a PostgreSQL operator token")
  }
  return routine(options, op, [options.left, options.right] as const, options.result, false, ([left, right], schema) =>
    schema === undefined
      ? { strings: ["(", ` ${op} `, ")"], values: [left!, right!] }
      : { strings: ["(", " operator(", `.${op}) `, ")"], values: [left!, identifier(schema), right!] })
}
