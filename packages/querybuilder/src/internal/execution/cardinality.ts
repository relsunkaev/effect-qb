import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

/** Failure raised when an execution result violates a requested cardinality. */
export interface ResultCardinalityError {
  readonly _tag: "ResultCardinalityError"
  readonly expected: "zeroOrOne" | "exactlyOne" | "nonEmpty"
  readonly actual: number
}

/** Requires an execution effect to contain at most one row. */
export function atMostOne<Rows extends readonly unknown[], Error, Context>(
  self: Effect.Effect<Rows, Error, Context>
): Effect.Effect<
  Rows extends readonly [] ? Option.None<never> : Rows extends readonly [unknown] ? Option.Some<Rows[number]>
    : Rows extends readonly [unknown, unknown, ...unknown[]] ? never : Option.Option<Rows[number]>,
  Error | (Rows["length"] extends 0 | 1 ? never : ResultCardinalityError), Context
>
export function atMostOne<E, R>(self: Effect.Effect<readonly unknown[], E, R>) {
  return Effect.flatMap(self, (rows) =>
    rows.length <= 1
      ? Effect.succeed(rows.length === 0 ? Option.none() : Option.some(rows[0]!))
      : Effect.fail({
          _tag: "ResultCardinalityError",
          expected: "zeroOrOne",
          actual: rows.length
        } satisfies ResultCardinalityError))
}

/** Requires an execution effect to contain exactly one row. */
export function exactlyOne<Rows extends readonly unknown[], Error, Context>(
  self: Effect.Effect<Rows, Error, Context>
): Effect.Effect<
  Rows extends readonly [unknown, unknown, ...unknown[]] ? never : 1 extends Rows["length"] ? Rows[number] : never,
  Error | (Rows["length"] extends 1 ? never : ResultCardinalityError), Context
>
export function exactlyOne<E, R>(self: Effect.Effect<readonly unknown[], E, R>) {
  return Effect.flatMap(self, (rows) =>
    rows.length === 1
      ? Effect.succeed(rows[0]!)
      : Effect.fail({
          _tag: "ResultCardinalityError",
          expected: "exactlyOne",
          actual: rows.length
        } satisfies ResultCardinalityError))
}

/** Requires an execution effect to contain at least one row. */
export function nonEmpty<Rows extends readonly unknown[], Error, Context>(
  self: Effect.Effect<Rows, Error, Context>
): Effect.Effect<
  Rows extends readonly [] ? never : Rows extends readonly [unknown, ...unknown[]] ? Rows : readonly [Rows[number], ...Rows[number][]],
  Error | (Rows extends readonly [unknown, ...unknown[]] ? never : ResultCardinalityError), Context
>
export function nonEmpty<E, R>(self: Effect.Effect<readonly unknown[], E, R>) {
  return Effect.flatMap(self, (rows) =>
    rows.length > 0
      ? Effect.succeed(rows as readonly [unknown, ...unknown[]])
      : Effect.fail({
          _tag: "ResultCardinalityError",
          expected: "nonEmpty",
          actual: 0
        } satisfies ResultCardinalityError))
}
