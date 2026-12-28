import { identifier } from "../internal/fragment.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { routine, type PgType, type ResultNullability, type RoutineOptions } from "./internal/routine.js"

/** Define an infix operator. The operator is a single token, never a SQL fragment. */
export const binary = <
  const Operator extends string, Left extends PgType, Right extends PgType, Result extends PgType,
  Mode extends ResultNullability = "maybe", ReadOnly extends boolean = false, SqlSchema extends string = ""
>(options: RoutineOptions<SqlSchema> & {
  readonly operator: NonEmptyStringInput<Operator>
  readonly left: Left
  readonly right: Right
  readonly result: Result
  readonly nullability?: Mode
  readonly readOnly?: ReadOnly
}) => {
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
