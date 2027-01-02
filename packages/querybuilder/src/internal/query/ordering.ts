import type * as Q from "./plan.js"
import type * as E from "../scalar.js"
import type { ColumnKey } from "../predicate/key.js"

type Ordered = { readonly orderBy: E.Any; readonly terms: readonly (readonly [E.Any, Q.OrderDirection])[] }
type Terms<R> = [Extract<R, Ordered>] extends [never] ? readonly [] : Extract<R, Ordered>["terms"]

// Inspect only the marker keys when appending. Checking all prior scalar
// types again at every step exhausts the compiler on long ORDER BY lists.
type Previous = { readonly orderBy: unknown; readonly terms: readonly unknown[] }

/** Keep one ordered tuple per SELECT. Other analyses consume the union of its expressions. */
export type AppendOrder<R, V extends E.Any, D extends Q.OrderDirection, Prev extends Previous = Extract<R, Previous>> =
  Exclude<R, Previous> | {
    readonly orderBy: V | Prev["orderBy"]
    readonly terms: readonly [...([Prev] extends [never] ? readonly [] : Prev["terms"]), readonly [V, D]]
  }

// Preserve modifier order inside a call, regardless of the order in which
// the caller applied FILTER, DISTINCT and the individual ORDER BY clauses.
type DirectionKey<D extends Q.OrderDirection> = Q.OrderDirection extends D ? "dynamic" : D
type TermKeys<T> = T extends readonly [] ? ""
  : T extends readonly [infer Head extends { readonly value: E.Any; readonly direction: Q.OrderDirection }, ...infer Tail]
    ? `${Q.GroupingKeyOfExpression<Head["value"]>} ${DirectionKey<Head["direction"]>},${TermKeys<Tail>}` : string

type CallModifiers<M> = `${M extends { readonly distinct: true } ? "distinct" : ""}(${
  M extends { readonly orderBy: infer Terms } ? TermKeys<Terms> : ""
})filter(${M extends { readonly filter: infer F extends E.Any } ? Q.GroupingKeyOfExpression<F> : ""})`

export type AggregateKey<Node, Base extends string> =
  `${Base}within(${Node extends { readonly withinGroup: infer D extends Q.OrderDirection } ? DirectionKey<D> : ""})${
    Node extends { readonly modifiers: infer M } ? CallModifiers<M> : ""
  }`

// For subqueries and windows without a canonical key, keep the typed
// expression. The renderer compares concrete plans and window definitions.
type Identity<V extends E.Any, Key = Q.GroupingKeyOfExpression<V>> = [Key] extends [never] ? V : Key
type Certain<Key, All = Key> = Key extends unknown ? [All] extends [Key] ? Key : never : never
type Keys<S> = [S] extends [E.Any] ? Certain<S extends E.Any ? Identity<S> : never>
  : S extends object ? string extends keyof S ? string : {
      [K in keyof S]: Keys<S[K]>
    }[keyof S] : never

// Resolve a bare ORDER BY identifier to an output alias, then to a
// directly projected input column. Qualified columns keep their source.
type NamedKey<S, Name, Output extends boolean, Path extends readonly string[] = []> =
  0 extends (1 & S) ? string
  : S extends E.Any
    ? Output extends true
      ? Q.SelectionProjectionEntries<S, Path> extends { readonly alias: Name } ? Identity<S> : never
      : Q.AstOf<S> extends { readonly kind: "column"; readonly columnName: Name; readonly tableName: infer Table }
        ? Table extends "" ? never : Identity<S>
        : never
    : S extends object ? string extends keyof S ? string : {
        [K in keyof S & (string | number)]: NamedKey<S[K], Name, Output, [...Path, `${K}`]>
      }[keyof S & (string | number)] : never

type BareKey<V extends E.Any, S, Name, Peers, Alias = NamedKey<S, Name, true>, Input = NamedKey<S | Peers, Name, false>> =
  [Alias] extends [never] ? [Input] extends [never] ? Identity<V> : Input : Alias
type Bare<Name = string> = { readonly kind: "column"; readonly tableName: ""; readonly columnName: Name }
type OrderKey<V, S, Peers = never> = V extends E.Any
  ? Q.AstOf<V> extends Bare<infer Name> ? BareKey<V, S, Name, Peers> : Identity<V>
  : never

// PostgreSQL accepts any permutation of the leading DISTINCT ON keys.
// ORDER BY may end before it exhausts the list. A conditional term cannot
// satisfy two different keys at once.
type Prefix<Rest extends Ordered["terms"], S, Peers, Allowed, Missing> =
  [Missing] extends [never] ? never
  : Rest extends readonly [readonly [infer V extends E.Any, unknown], ...infer Tail extends Ordered["terms"]]
    ? OrderKey<V, S, Peers> extends infer Key
      ? [Key] extends [Allowed] ? Prefix<Tail, S, Peers, Allowed, Exclude<Missing, Certain<Key>>>
        : string extends Key ? never : "distinctOnOrder"
      : never
    : never

// An unqualified input can also match an unprojected DISTINCT ON term.
type DistinctOnIssues<R, S, Values, Orders = Extract<R, Ordered>["orderBy"]> = Values extends readonly E.Any[]
  ? Prefix<Terms<R>, S, Values[number],
      { [K in keyof Values]: Certain<OrderKey<Values[K], S, Orders>> }[number],
      OrderKey<Values[number], S, Orders>>
  : never

// A projected alias remains valid even when its expression is conditional.
type PlainInput<V extends E.Any, S> = Q.AstOf<V> extends Bare<infer Name>
  ? [NamedKey<S, Name, true>] extends [never] ? OrderKey<V, S> : never
  : Identity<V>

// MySQL also accepts calculations on directly projected columns. Only
// inspect the local references of nonmatching ORDER BY expressions.
type MysqlInputs<V, S, Local> =
  0 extends (1 & V) ? never
  : V extends E.Any
    ? E.Any extends V ? never : Q.AstOf<V> extends infer N
      ? N extends { readonly kind: "column"; readonly tableName: infer Name }
        ? Name extends Local | "" ? PlainInput<V, S> : never
        : N extends { readonly plan: infer P extends Q.Plan.Any }
          ? MysqlInputs<Q.ExpressionChildren<N>, S, Local> |
            MysqlInputs<Q.SelectionOfPlan<P> | Q.ClauseInputs<P>, S, Local & Q.OutstandingOfPlan<P>>
          : N extends { readonly kind: "literal" | "parameter" } ? never
          : MysqlInputs<Q.ExpressionChildren<N>, S, Local>
      : never
    : V extends Record<string, unknown> ? MysqlInputs<V[keyof V], S, Local> : never

type DistinctOrder<V, S, Local, Projected = Keys<S>> = V extends E.Any
  ? [PlainInput<V, S>] extends [Projected] ? never
    : "distinctOrder" | (Exclude<MysqlInputs<V, S, Local>, Projected> extends never ? never : "mysqlDistinctOrder")
  : never

type DistinctIssues<P extends Q.Plan.Any, R, S = Q.SelectionOfPlan<P>> =
  "localDistinct" extends R
    ? DistinctOrder<Extract<R, Ordered>["orderBy"], S, keyof Q.AvailableOfPlan<P>>
    : DistinctOnIssues<R, S, Extract<R, { readonly distinctTerms: unknown }>["distinctTerms"]>

type Page = { readonly page: string; readonly variable: string }
type PageIssues<P extends Q.Plan.Any, R> = [Extract<R, Page>] extends [never] ? never
  : Extract<Extract<R, Page>["variable"], keyof Q.AvailableOfPlan<P>> extends never ? never : "localPage"

export type Issues<P extends Q.Plan.Any> = P extends unknown ? BranchIssues<P> : never
type BranchIssues<P extends Q.Plan.Any, R = Q.PlanRequirements<P>> =
  | PageIssues<P, R>
  | ([Extract<R, Ordered>] extends [never] ? never : DistinctIssues<P, R>)
  | (Q.StatementOfPlan<P> extends "select" ? keyof Q.SelectionOfPlan<P> extends never ? "emptySelect" : never : never)

export type Forbidden<D> =
  | "localPage" | "distinctOnOrder"
  | (D extends "postgres" ? "distinctOrder" : "emptySelect")
  | (D extends "mysql" ? "computedPage" | "mysqlDistinctOrder" : never)

// A complete non-deferrable primary key determines the remaining base
// columns. Never extend the proof to a view, subquery, or join partner.
type Dependent<B, Grouped> =
  B extends { readonly primaryKey: infer K extends string; readonly fields: infer F extends string; readonly name: infer N extends string }
    ? [K] extends [never] ? never
      : string extends K ? never
      : [`column:${ColumnKey<N, K>}`] extends [Grouped] ? `column:${ColumnKey<N, F>}` : never
    : never

export type Grouped<P extends Q.Plan.Any, G extends string = Q.GroupedOfBranch<P>, A extends Q.AvailableOfPlan<P> = Q.AvailableOfPlan<P>> =
  [G] extends [never] ? never : G | Dependent<A[keyof A]["_boundTable"], G>
