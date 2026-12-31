import * as Schema from "effect/Schema"
import { type IdentifierInput, qualify, type Qualified } from "./internal/schema-identifier.js"
import type { Routine } from "./internal/routine.js"
import { binary } from "./operator.js"
import { define as defineType, type DefinedType } from "./type.js"
import { postgresDatatypes as PgType } from "./datatypes/index.js"

type Text<S extends string> = DefinedType<
  Qualified<S, "citext">, typeof Schema.String, "citext"
> & { readonly exactStringEquality: false }
type Predicate<S extends string, Op extends string> = Routine<
  readonly [Text<S>, Text<S>], ReturnType<typeof PgType.bool>, "propagate", false, true, Op, S, "citext", string, "immutable"
>

export interface Citext<S extends string> {
  readonly type: () => Text<S>
  readonly column: Text<S>["column"]
  readonly eq: Predicate<S, "=">
  readonly neq: Predicate<S, "<>">
  readonly like: Predicate<S, "~~">
}

const witness = <S extends string = "">(schema?: IdentifierInput<S>): Text<S> =>
  Object.assign(defineType({
    name: qualify(schema, "citext"),
    schema: Schema.String,
    extension: "citext"
  }), { exactStringEquality: false as const })

const comparisons = <S extends string>(text: Text<S>, schema?: IdentifierInput<S>) => {
  const comparison = {
    ...(schema === undefined ? {} : { schema }),
    extension: "citext",
    left: text,
    right: text,
    result: PgType.bool(),
    readOnly: true,
    volatility: "immutable",
    nullability: "propagate"
  } as const
  return {
    eq: () => binary({ ...comparison, operator: "=" }),
    neq: () => binary({ ...comparison, operator: "<>" }),
    like: () => binary({ ...comparison, operator: "~~" })
  }
}

/** Qualify both type and operators when citext is installed off the search path. */
export function make(): Citext<"">
export function make<S extends string>(schema: IdentifierInput<S>): Citext<S>
export function make<S extends string = "">(schema?: IdentifierInput<S>) {
  const text = witness<S>(schema)
  const ops = comparisons<S>(text, schema)
  return {
    type: () => text,
    column: () => text.column(),
    eq: ops.eq(),
    neq: ops.neq(),
    like: ops.like()
  }
}

const text = /*#__PURE__*/ witness()
const ops = /*#__PURE__*/ comparisons<"">(text)

export const type: Citext<"">["type"] = () => text
export const column: Citext<"">["column"] = () => text.column()
export const eq: Citext<"">["eq"] = /*#__PURE__*/ ops.eq()
export const neq: Citext<"">["neq"] = /*#__PURE__*/ ops.neq()
export const like: Citext<"">["like"] = /*#__PURE__*/ ops.like()
