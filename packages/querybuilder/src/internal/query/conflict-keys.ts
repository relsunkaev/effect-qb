import type * as Ast from "../expression-ast.js"
import * as Table from "../table-state.js"
import type { ConflictTargetClause, InsertSourceClause } from "./ast.js"
import type { ConflictArbitersOf, DdlColumnInput, IsUnion, NormalizeDdlColumns, SameColumnSet } from "./dsl-source-types.js"
import type * as Query from "./plan.js"
import { expressionNode } from "./visitor.js"

type Known<V, Nulls> = true extends IsUnion<V> ? false
  : V extends null ? Nulls
  : V extends string | number | boolean | bigint ? {} extends Record<`${V}`, never> ? false : true
  : false

// Keep a tuple's members together. Combining per-column unions would
// report a duplicate when only parts of two different composite keys recur.
export type Key<Row, C extends string, Nulls> = [Row] extends [Record<C, unknown>]
  ? false extends { [K in C]: Known<Row[K], Nulls> }[C] ? never : Pick<Row, C>
  : never

type Literal<V> = V extends { readonly [Ast.TypeId]: Ast.LiteralNode<infer Value> } ? Value : V
type Part<V, Nulls> = Known<V, Nulls> extends true
  ? V extends string ? `s${V}` : V extends number ? `n${V}` : V extends bigint ? `i${V}`
    : V extends boolean ? `b${V}` : "null"
  : never

// Group tuple positions by each exact key part. Only a repeated prefix
// needs the next column, and long input tuples need no per-row recursion.
type Group<Rows, Field extends string, Nulls, I extends keyof Rows> = {
  [K in I as [Rows[K]] extends [Record<Field, unknown>]
    ? Part<Literal<Rows[K][Field]>, Nulls> : never]: K
}

export type Repeated<
  Rows, Fields extends readonly string[], Nulls, I extends keyof Rows = Extract<keyof Rows, `${number}`>
> = Fields extends readonly [infer F extends string, ...infer Tail extends string[]]
  ? Group<Rows, F, Nulls, I> extends infer G
    ? true extends { [K in keyof G]: true extends IsUnion<G[K]>
        ? Tail extends [] ? true : Repeated<Rows, Tail, Nulls, G[K] & keyof Rows>
        : false }[keyof G] ? true : false
    : false
  : false

// Plain VALUES is a single statement. Carry only the names of repeated,
// unconditional arbiters, never the input rows or their payload values.
type RepeatedArbiter<Rows, K> = K extends Table.ConflictArbiter<infer Columns, "unconditional">
  ? K extends { readonly customEquality: true } ? never
    : Repeated<Rows, Columns, K extends { readonly nullsNotDistinct: true } ? true : false> extends true
      ? { readonly columns: Columns; readonly name: K["constraint"] extends true ? K["name"] : never }
      : never
  : never

export type Duplicates<P extends Query.Plan.Any, S> = S extends {
  readonly kind: "values"
  readonly [Query.QueryTypeId]?: { readonly inputs: infer Rows extends readonly [unknown, unknown, ...unknown[]] }
} ? RepeatedArbiter<Rows, ConflictArbitersOf<Table.AnyTable, Query.MutationTargetOfPlan<P>>> : never

export type Checked<Target, Options> = Options extends { readonly checkDuplicateKeys: true; readonly update: object }
  ? Target extends { readonly constraint: infer Name extends string } ? Name
    : Target extends { readonly columns: infer C extends DdlColumnInput } ? NormalizeDdlColumns<C>
    : Target extends DdlColumnInput ? NormalizeDdlColumns<Target> : never
  : never

type Matches<K, D> = D extends { readonly columns: infer C extends readonly string[]; readonly name: infer N }
  ? K extends readonly string[] ? SameColumnSet<C, K>
    : K extends string ? K extends N ? true : false : false
  : false
type Check<K, D> = true extends Matches<K, D>
  ? { readonly __effect_qb_error__: "Duplicate literal key in one updating statement" } : unknown

// The conflict modifier can precede or follow the source.
export type SourceCheck<P extends Query.Plan.Any, S> = Query.FactsOfPlan<P> extends { readonly checkingKeys: infer K }
  ? Check<K, Duplicates<P, S>> : unknown
export type ActionCheck<P extends Query.Plan.Any, Target, Options> =
  Options extends { readonly checkDuplicateKeys: true }
    ? Check<Checked<Target, Options>, Extract<Query.FactsOfPlan<P>, { readonly duplicates: unknown }>["duplicates"]>
    : unknown

// Map keeps primitive identity without coercing bigint, number or strings.
// Each invocation is scoped to one rendered SQL statement.
export const duplicateKeyCheck = (table: Table.AnyTable, target: ConflictTargetClause) => {
  const matches = table[Table.TypeId].conflictArbiters.filter(k =>
    k.scope === "unconditional" && !k.customEquality &&
    (target.kind === "constraint" ? k.constraint && target.name === k.name
      : k.columns.length === target.columns.length && k.columns.every(column => target.columns.includes(column))))
  if (!matches[0]) return
  const keys = matches[0].columns
  const nullsMatch = matches.some(k => k.nullsNotDistinct)
  return (rows: readonly Record<string, unknown>[]) => {
    type Seen = Map<unknown, Seen>
    const seen: Seen = new Map()
    outer: for (const [index, row] of rows.entries()) {
      let at = seen
      for (const [position, key] of keys.entries()) {
        const value = row[key]
        if (value === null ? !nullsMatch :
          typeof value !== "number" && typeof value !== "bigint" && typeof value !== "string" && typeof value !== "boolean") {
          continue outer
        }
        let next = at.get(value)
        if (next === undefined) at.set(value, next = new Map())
        else if (position === keys.length - 1) return index
        at = next
      }
    }
    return undefined
  }
}

export const assertUniqueValues = (
  table: Table.AnyTable, source?: InsertSourceClause, target?: ConflictTargetClause
) => {
  if (source?.kind !== "values" || !target || source.rows.length < 2) return
  const check = duplicateKeyCheck(table, target)
  if (!check) return
  const rows = source.rows.map(row => {
    const values: Record<string, unknown> = Object.create(null)
    for (const assignment of row.values) {
      const node = expressionNode(assignment.value)
      if (node.kind === "literal") values[assignment.columnName] = node.value
    }
    return values
  })
  if (check(rows) !== undefined) {
    throw new TypeError("Duplicate conflict key in a single ON CONFLICT DO UPDATE statement")
  }
}
