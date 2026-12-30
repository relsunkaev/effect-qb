import * as Schema from "effect/Schema"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { qualify, type Qualified } from "./internal/schema-identifier.js"
import type { Routine } from "./internal/routine.js"
import { binary } from "./operator.js"
import { type as PgType, type DefinedType } from "./type.js"

type Text<S extends string> = DefinedType<
  Qualified<S, "citext">, typeof Schema.String
> & { readonly exactStringEquality: false }
type Predicate<S extends string, Op extends string> = Routine<
  readonly [Text<S>, Text<S>], ReturnType<typeof PgType.bool>, "propagate", false, true, Op, S
>

export interface Citext<S extends string> {
  readonly type: () => Text<S>
  readonly column: Text<S>["column"]
  readonly eq: Predicate<S, "=">
  readonly neq: Predicate<S, "<>">
  readonly like: Predicate<S, "~~">
}

/** Qualify both type and operators when citext is installed off the search path. */
export function make(): Citext<"">
export function make<S extends string>(schema: NonEmptyStringInput<S>): Citext<S>
export function make<S extends string = "">(schema?: S) {
  const text = Object.assign(PgType.define({
    name: qualify(schema, "citext"),
    schema: Schema.String,
    extension: "citext"
  }), { exactStringEquality: false as const })
  const comparison = {
    ...(schema === undefined ? {} : { schema }),
    extension: "citext",
    left: text,
    right: text,
    result: PgType.bool(),
    readOnly: true,
    nullability: "propagate"
  } as const
  return {
    type: () => text,
    column: () => text.column(),
    eq: binary({ ...comparison, operator: "=" }),
    neq: binary({ ...comparison, operator: "<>" }),
    like: binary({ ...comparison, operator: "~~" })
  }
}

export const { type, column, eq, neq, like } = make()
