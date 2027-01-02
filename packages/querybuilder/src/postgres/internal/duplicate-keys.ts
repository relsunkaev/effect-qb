import type * as Ast from "../../internal/expression-ast.js"
import type { IntegerOrder } from "../../internal/literal-number.js"
import type { ConflictArbitersOf, IsUnion, NormalizeDdlColumns, SameColumnSet } from "../../internal/query/dsl-source-types.js"
import type { Key, Repeated } from "../../internal/query/conflict-keys.js"
import type { OneKey, TargetTable } from "../bulk-insert.js"

type Columns = string | readonly [string, ...string[]]
// Custom operator classes and collations are outside literal equality.
// A named constraint can also have different null semantics than an
// index on the same columns. Column inference uses every matching key.
type NullsMatch<T extends TargetTable, C extends Columns, K = ConflictArbitersOf<TargetTable, T>> =
  K extends { readonly columns: infer Keys extends readonly string[]; readonly scope: "unconditional" }
    ? K extends { readonly customEquality: true } ? never
      : SameColumnSet<Keys, NormalizeDdlColumns<C>> extends true
        ? K extends { readonly nullsNotDistinct: true } ? true : false
        : never
    : never

type Width<Keys, Count extends unknown[] = []> =
  [Keys] extends [never] ? Count : Width<Exclude<Keys, OneKey<Keys>>, [unknown, ...Count]>

type Ref = { readonly [Ast.TypeId]: Ast.ExcludedNode | Ast.ColumnNode }
type Scalar = string | number | boolean | bigint | null
type ExtraBinds<U> = Width<{ [K in keyof U]: U[K] extends Ref ? never : K }[keyof U]>
type Fits<Width extends unknown[], Limit extends number> = IntegerOrder<Width["length"], Limit> extends 1 ? false : true

// For a uniform tuple, round the number of columns up to a power of ten
// and allow the update parameters on every row. Even this loose upper
// bound usually fits. Avoid building a tuple proportional to the limit.
type UpperBound<N extends string, Width extends string> = Width extends `${infer _}${infer Rest}`
  ? UpperBound<`${N}0`, Rest> : N extends `${infer Bound extends number}` ? Bound : number
type FieldsOf<Row> = Row extends unknown ? keyof Row : never
type Uniform<Rows extends readonly unknown[], Limit extends number, Extra extends unknown[], F = FieldsOf<Rows[number]>> =
  [F] extends [keyof Rows[number]]
    ? undefined extends Rows[number][keyof Rows[number]] ? false
      : IntegerOrder<UpperBound<`${Rows["length"]}`, `${[...Width<F>, ...Extra]["length"] & number}`>, Limit> extends 1
        ? false : true
    : false

// Walk tuple positions, keeping the same row type throughout instead of
// instantiating the entire remaining tuple at each step.
type Positions<Rows extends readonly unknown[]> = { [I in keyof Rows]: I }
type Next<Rows extends readonly unknown[]> = Positions<Rows> extends readonly [unknown, ...infer Rest] ? Rest : []
type NextOf<Rows extends readonly unknown[], I> =
  I extends keyof Next<Rows> ? Next<Rows>[I] : never

type SeenBefore<K, Seen> = [K] extends [never] ? false : [K] extends [Seen] ? true : false

// Match writeRows' grouping by the set of supplied columns and its first
// parameter split. If rendering could cause a second split, let the check
// on the actual statement decide.
type Duplicate<
  Rows extends readonly unknown[], C extends string, Nulls, Limit extends number, Extra extends unknown[],
  I = "0", Fields = never, Used extends unknown[] = [], Seen = never, Found = false,
  Row = I extends keyof Rows ? Rows[I] : never, Keys = keyof Row, K = Key<Row, C, Nulls>,
  Total extends unknown[] = [...Used, ...Width<Keys>],
  Last = true extends Found ? Fits<[...Used, ...Extra], Limit> : false
> = [I] extends [never] ? Last
  : undefined extends Row[keyof Row] ? false
  : [Keys, Fields, Fits<Total, Limit>] extends [Fields, Keys, true]
    ? Continue<Rows, C, Nulls, Limit, Extra, NextOf<Rows, I>, Fields, Total, Seen | K, Found | SeenBefore<K, Seen>>
    : Last extends true ? true
    : Continue<Rows, C, Nulls, Limit, Extra, NextOf<Rows, I>, Keys, Width<Keys>, K>

// Evaluate long scans in blocks so a large tuple does not reach
// TypeScript's conditional recursion limit.
type Continue<
  Rows extends readonly unknown[], C extends string, Nulls, Limit extends number, Extra extends unknown[],
  I, Fields, Used extends unknown[], Seen, Found = false
> = [I] extends [`${string}00`]
  ? Duplicate<Rows, C, Nulls, Limit, Extra, I, Fields, Used, Seen, Found> & boolean
  : Duplicate<Rows, C, Nulls, Limit, Extra, I, Fields, Used, Seen, Found>

type InOneStatement<
  Rows extends readonly unknown[], C extends readonly string[], Nulls, Limit extends number, Extra extends unknown[]
> = Uniform<Rows, Limit, Extra> extends true
  ? Repeated<Rows, C, Nulls>
  : Duplicate<Rows, C[number], Nulls, Limit, Extra>

export type DuplicateKeyCheck<
  T extends TargetTable, Rows extends readonly unknown[], C extends Columns,
  U, Returning, Limit extends number, Check extends boolean
> = {
  /** Reject identical primitive keys in one updating statement. Database collations can identify additional conflicts. */
  readonly checkDuplicateKeys?: Check
} & NoInfer<Check extends true
  ? [U] extends [never] ? unknown
    : number extends Rows["length"] | Limit ? unknown
    : true extends IsUnion<C> | IsUnion<Limit> ? unknown
    : [NullsMatch<T, C>] extends [never] ? unknown
    : [Returning[keyof Returning]] extends [Ref]
      ? [U[keyof U]] extends [Ref | Scalar]
        ? true extends InOneStatement<Rows, NormalizeDdlColumns<C>, true extends NullsMatch<T, C> ? true : false, Limit, ExtraBinds<U>>
          ? { readonly __effect_qb_error__: "Duplicate literal key in one updating statement" } : unknown
        : unknown
      : unknown
  : unknown>
