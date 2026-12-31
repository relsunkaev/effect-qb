import * as Ast from "../expression-ast.js"
import type { CoversKey } from "../key-proof.js"
import type { FalseFormula, TrueFormula } from "../predicate/formula.js"
import type { FormulaOfPredicate } from "../predicate/normalize.js"
import { analyzeFormula, formulaOfExpression } from "../predicate/runtime.js"
import * as Scalar from "../scalar.js"
import * as Table from "../table-state.js"
import type { ReferenceStorage } from "../table-options.js"
import type { ConflictArbitersOf, IsUnion } from "./dsl-source-types.js"
import * as Q from "./plan.js"
import { expressionNode, type QueryScope, visitQuery } from "./visitor.js"

// "many" means at least two. Collapse unrestricted results to an array
// while retaining the minimum for transforms such as exactlyOne.
type AnyCount = 0 | 1 | "many"
type MultipleRows<Row> = readonly [Row, Row, ...Row[]]
export type RowsFor<C extends AnyCount, Row> =
  "many" extends C
    ? 1 extends C ? 0 extends C ? readonly Row[] : readonly [Row, ...Row[]]
      : 0 extends C ? readonly [] | MultipleRows<Row> : MultipleRows<Row>
    : C extends 0 ? readonly [] : readonly [Row]

// A key can be constrained without proving the exact stored spelling under
// a collation. Do not use equality after a lossy numeric or text coercion.
type LiteralInput<Db> = Db extends { readonly family: "text" | "uuid" } ? string
  : Db extends { readonly family: "boolean" } ? boolean
  : Db extends { readonly kind: "smallint" | "int" | "int2" | "int4"; readonly dialect: "standard" | "postgres" | "mysql" | "sqlite" } ? number
  : never

type Equality<C, V> = true extends IsUnion<C> ? never
  : C extends Scalar.Any & { readonly [Ast.TypeId]: Ast.ColumnNode<infer T, infer K> }
    ? string extends T | K ? never : true extends IsUnion<T> | IsUnion<K> ? never
      : [V] extends [{ readonly [Ast.TypeId]: Ast.LiteralNode<infer Value> }]
        ? [Value] extends [LiteralInput<Scalar.DbTypeOf<C>>] ? readonly [T, K] : never
        : [V] extends [Scalar.Any & { readonly [Ast.TypeId]: Ast.ParameterNode }]
          ? [ReferenceStorage<Scalar.DbTypeOf<V>>] extends [ReferenceStorage<Scalar.DbTypeOf<C>>] ? readonly [T, K] : never
          : never
    : never

// Do not pool keys from alternatives, non-equality comparisons or IN lists.
export type EqualityKeys<P> = true extends IsUnion<P> ? never :
  P extends { readonly [Ast.TypeId]: Ast.BinaryNode<"eq", infer L, infer R> }
    ? Equality<L, R> | Equality<R, L>
    : P extends { readonly [Ast.TypeId]: Ast.VariadicNode<"and", infer Terms> }
      ? number extends Terms["length"] ? never : { [I in keyof Terms]: EqualityKeys<Terms[I]> }[number]
      : never

type KeyColumns<R, Name> =
  R extends { readonly where: unknown; readonly equalities?: infer P } ? Extract<P, readonly [Name, string]>[1] : never
type Candidates<K> = K extends Table.AnyTable ? ConflictArbitersOf<Table.AnyTable, K> : K
type ByKey<P extends Q.Plan.Any, Name extends string, R> =
  NonNullable<Q.AvailableOfPlan<P>[Name]["_boundTable"]> extends { readonly uniqueKeys: infer Keys }
    ? CoversKey<Candidates<Keys>, KeyColumns<R, Name>> : false

type ValuesCount<N> = number extends N ? 1 | "many" : N extends 0 | 1 ? N : "many"
type SourceCount<P extends Q.Plan.Any, R, Names extends string = keyof Q.AvailableOfPlan<P> & string,
  Values = Extract<R, { readonly valuesCount: number }>> =
  [Names] extends [never] ? 1
  : true extends IsUnion<Names> ? AnyCount
  : [Values] extends [never] ? ByKey<P, Names, R> extends true ? 0 | 1 : AnyCount
  : Values extends { readonly valuesCount: infer N } ? ValuesCount<N> : AnyCount

type Reduced<C> = C extends "many" ? 1 | "many" : C
type Filtered<C> = C extends "many" ? AnyCount : C | 0

type Detail<P extends Q.Plan.Any, R, C = SourceCount<P, R>> =
  Q.FactsOfPlan<P>["contradiction"] extends true ? 0
    : Q.AssumptionsOfPlan<P> extends TrueFormula
      ? [Q.GroupedOfBranch<P> | Extract<R, "localDistinct" | { readonly distinctOn: unknown }>] extends [never] ? C : Reduced<C>
      : Filtered<C>

// Grouping validation rejects a possible aggregate. A guaranteed row needs
// the stronger proof that one aggregate is present on every alternative.
type Definite<S, Local extends string> = [S] extends [never] ? false :
  S extends Scalar.Any ? Q.SelectionHasAggregate<S, Local> :
  S extends object ? true extends {
    [K in keyof S]: [Definite<S[K], Local>] extends [true] ? true : false
  }[keyof S] ? true : false : false

type OrderFields<R> = R extends { readonly terms: infer Terms extends readonly unknown[] }
  ? { [I in keyof Terms]: Terms[I] extends readonly [infer Value, unknown] ? Value : never } : never

type Aggregate<S, Local extends string> = [Q.SelectionHasAggregate<S, Local>] extends [false] ? false
  : [Definite<S, Local>] extends [true] ? true : boolean

type AggregateOf<P extends Q.Plan.Any, R, Order = OrderFields<R>> =
  Aggregate<[Order] extends [never] ? Q.SelectionOfPlan<P> : { fields: Q.SelectionOfPlan<P>; order: Order }, Q.ScopedNamesOfPlan<P>>

type Ungrouped<P extends Q.Plan.Any, R, Having = Extract<R, { readonly having: unknown }>, A = AggregateOf<P, R>> =
  [Having] extends [never] ? A extends true ? 1 : Detail<P, R>
  : Having extends { readonly having: infer H }
    ? [FormulaOfPredicate<H>] extends [FalseFormula] ? 0
      : [A] extends [true] ? 0 | 1
      : [Aggregate<H, Q.ScopedNamesOfPlan<P>>] extends [true] ? 0 | 1
      // HAVING on MySQL can filter individual rows without grouping.
      : Filtered<SourceCount<P, R>> | 1
    : AnyCount

type SelectCount<P extends Q.Plan.Any, R = Q.PlanRequirements<P>> =
  "opaque" extends R ? AnyCount :
  [Q.GroupedOfBranch<P>] extends [never] ? Ungrouped<P, R> : Detail<P, R>

type RawCount<P extends Q.Plan.Any> =
  Q.StatementOfPlan<P> extends "select" ? SelectCount<P>
  : Q.StatementOfPlan<P> extends "set" ? Q.FactsOfPlan<P> extends { readonly setCount: infer N extends AnyCount } ? N : AnyCount
  : keyof Q.SelectionOfPlan<P> extends never ? 0
  : Q.StatementOfPlan<P> extends "update" | "delete" ? Q.FactsOfPlan<P>["contradiction"] extends true ? 0 : AnyCount
  : AnyCount

// SQLite treats negative offsets as zero. Distribute literal choices before
// discarding an exact minimum or maximum.
type WithOffset<C, Offset> = [Offset] extends [never] ? C
  : number extends Offset ? Filtered<C>
  : Offset extends number ? Offset extends 0 ? C : `${Offset}` extends `-${string}` ? C
    : C extends "many" ? Offset extends 1 ? 1 | "many" : AnyCount : 0
  : C

type Paged<C, Limit> = [Limit] extends [never] ? C
  : number extends Limit ? Filtered<C>
  : Limit extends 0 ? 0 : Limit extends 1 ? C extends 0 ? 0 : 1 : C

type Size<P extends Q.Plan.Any, Mode extends "limit" | "offset"> =
  Extract<Q.PlanRequirements<P>, { readonly page: Mode }> extends infer Page
    ? Page extends { readonly size: infer N } ? N : never : never

export type Count<P extends Q.Plan.Any> = P extends { readonly _resolvedRows: infer N extends AnyCount } ? N
  : Q.Plan.Any extends P ? AnyCount
  : P extends unknown ? Paged<WithOffset<RawCount<P>, Size<P, "offset">>, Size<P, "limit">> : never

// Both endpoints saturate at two. A maximum of two has no finite upper
// bound. Keeping the minimum distinguishes UNION ALL from UNION DISTINCT.
type Bound = 0 | 1 | 2
type Bounds = readonly [minimum: Bound, maximum: Bound]
const empty: Bounds = [0, 0]
const one: Bounds = [1, 1]
const anyCount: Bounds = [0, 2]
const cap = (n: number): Bound => n < 1 ? 0 : n === 1 ? 1 : 2
const distinct = ([min, max]: Bounds): Bounds => [min ? 1 : 0, max]

const setBounds = (plan: Q.Plan.Any): Bounds => {
  const ast = Q.getAst(plan)
  let rows = rowBounds(ast.setBase as Q.Plan.Any)
  for (const op of ast.setOperations ?? []) {
    const [l, max] = rows
    const [r, rightMax] = rowBounds(op.query as Q.Plan.Any)
    if (op.kind === "union") rows = [cap(l + r), cap(max + rightMax)]
    else if (op.kind === "intersect") rows = [0, cap(Math.min(max, rightMax))]
    else rows = [op.all || !rightMax ? cap(l - rightMax) : 0, max]
    if (!op.all) rows = distinct(rows)
  }
  return rows
}

const sourceBounds = (plan: Q.Plan.Any): Bounds => {
  const ast = Q.getAst(plan)
  if (ast.joins.length) return anyCount
  if (!ast.from) return one
  const source = ast.from.source
  if (!source || typeof source !== "object" && typeof source !== "function") return anyCount
  if (Table.TypeId in source) {
    const table = source as Table.AnyTable
    // A view has no declared unique keys.
    return table[Table.TypeId].checks?.keyLookup(table, ast.where) ? [0, 1] : anyCount
  }
  if ("kind" in source && source.kind === "values" && "rows" in source && Array.isArray(source.rows)) {
    const count = cap(source.rows.length)
    return [count, count]
  }
  return anyCount
}

export const selectionCardinality = (plan: Q.Plan.Any) => {
  let aggregate = false
  let opaque = false
  visitQuery(plan, {
    expression(scope, value, node, windowCall) {
      if (node.kind === "function" && node.readOnly === false || node.kind === "customSql" && node.readOnly !== true) {
        opaque = true
      }
      if (aggregate || windowCall || !Ast.isAggregateCall(node)) return
      // A correlated aggregate belongs to the closest scope supplying any
      // argument. A count with no dependencies belongs to its own SELECT.
      const deps = Object.keys(value[Scalar.TypeId].dependencies)
      let owner: QueryScope | undefined = scope
      while (owner && deps.length) {
        const { aliases } = owner
        if (deps.some(name => aliases.has(name))) break
        owner = owner.parent
      }
      aggregate = owner?.plan === plan
    }
  })
  return { opaque, aggregate }
}

const selectBounds = (plan: Q.Plan.Any): Bounds => {
  const ast = Q.getAst(plan)
  const { opaque, aggregate } = selectionCardinality(plan)
  if (opaque) return anyCount
  if (ast.having.some(({ predicate }) => formulaOfExpression(predicate).kind === "false")) return empty
  if (!ast.groupBy.length && aggregate) return ast.having.length ? [0, 1] : one
  if (!ast.groupBy.length && ast.having.length) return [0, sourceBounds(plan)[1]]
  const { assumptions } = Q.getQueryState(plan)
  if (analyzeFormula(assumptions).contradiction) return empty
  let rows = sourceBounds(plan)
  if (assumptions.kind !== "true") rows = [0, rows[1]]
  return ast.distinct || ast.groupBy.length ? distinct(rows) : rows
}

const cache = new WeakMap<Q.Plan.Any, Bounds>()
export const rowBounds = (plan: Q.Plan.Any): Bounds => {
  const cached = cache.get(plan)
  if (cached) return cached
  const ast = Q.getAst(plan)
  let rows = ast.kind === "select" ? selectBounds(plan) : ast.kind === "set" ? setBounds(plan)
    : !Object.keys(ast.select).length ? empty
    : (ast.kind === "update" || ast.kind === "delete") && analyzeFormula(Q.getQueryState(plan).assumptions).contradiction
      ? empty : anyCount
  const offset = ast.offset && expressionNode(ast.offset)
  if (offset) {
    const n = offset.kind === "literal" && typeof offset.value === "number" ? Math.max(0, offset.value) : undefined
    rows = [n === undefined ? 0 : cap(rows[0] - n), n && rows[1] <= 1 ? 0 : rows[1]]
  }
  const limit = ast.limit && expressionNode(ast.limit)
  if (limit) {
    if (limit.kind !== "literal" || typeof limit.value !== "number") rows = [0, rows[1]]
    else if (limit.value === 0) rows = empty
    else if (limit.value === 1) rows = [rows[0] ? 1 : 0, rows[1] ? 1 : 0]
  }
  cache.set(plan, rows)
  return rows
}
