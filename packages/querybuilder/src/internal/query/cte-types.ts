import type * as Q from "./plan.js"
import type { SupportedDialect } from "./requirements.js"
import type { NestedAccess } from "./inspection-types.js"
import type * as Expression from "../scalar.js"
import type { SetIssue } from "./set-operation.js"
import type { PromotedBranch } from "../coercion/branch.js"

type Write = "insert" | "update" | "delete"

export type Body<P extends Q.Plan.Any> =
  Q.StatementOfPlan<P> extends "select" | "set" | Write ? Q.DerivedSourceCompatiblePlan<P> : never

export type Definition<P extends Q.Plan.Any, Name extends string> = P extends unknown
  ? Q.StatementOfPlan<P> extends Write
    ? keyof Q.SelectionOfPlan<P> extends never ? EffectCte<P, Name> : Q.CteSource<P, Name>
    : Q.CteSource<P, Name>
  : never

export interface EffectCte<P extends Q.Plan.Any, Name extends string> {
  readonly kind: "cte"
  readonly name: Name
  readonly plan: P
  readonly effectOnly: true
}

// Direct read dependencies share their containing WITH list. An expression
// or derived table opens a child scope. Only writes are always root-owned.
type Owner = "local" | "root" | "nested"
export interface Binding<Name extends string, Plan, Level extends Owner, Token = never> {
  readonly cte: Name
  readonly definition: Plan
  readonly owner: Level
  readonly token: Token
}

type Entry = Binding<string, unknown, Owner, unknown>
type Forbidden<D extends string> = { readonly invalidCte: D }
type NameKey<Name extends string, D> =
  string extends Name ? never : D extends "sqlite" | "mysql" ? Lowercase<Name> : Name

type Distinct<A extends Entry, B extends Entry, D> = B extends unknown
  ? NameKey<A["cte"], D> extends NameKey<B["cte"], D>
    ? [A["definition"], A["token"]] extends [B["definition"], B["token"]]
      ? [B["definition"], B["token"]] extends [A["definition"], A["token"]] ? never : A["cte"]
      : A["cte"]
    : never
  : never

type VisibleNames<P extends Q.Plan.Any> =
  | NestedAccess<P>["inspectedUnqualified"]
  | Extract<Q.PlanRequirements<P>, { readonly inspectedUnqualified: string }>["inspectedUnqualified"]

type Conflict<Here extends Entry, All extends Entry, Tables extends string, D> = Here extends unknown
  ? string extends Here["cte"] ? never
    : NameKey<Here["cte"], D> extends NameKey<Tables, D> ? Here["cte"]
    : Distinct<Here, All, D>
  : never

type Collision<P extends Q.Plan.Any, D, Entries extends Entry = Extract<Q.PlanRequirements<P>, Entry>> =
  [Entries] extends [never] ? never
  : Conflict<Exclude<Entries, { readonly owner: "nested" }>, Entries, VisibleNames<P>, D>

type Child<Entry> = Entry extends Binding<infer Name, infer Plan, "local", infer Token>
  ? Binding<Name, Plan, "nested", Token> : never

type InvalidNames<P extends Q.Plan.Any, D extends SupportedDialect = SupportedDialect> = D extends unknown
  ? [Collision<P, D>] extends [never] ? never : Forbidden<D> : never

export type Nested<P extends Q.Plan.Any, Direct = Extract<Q.PlanRequirements<P>, Binding<string, unknown, "local", unknown>>> =
  [Direct] extends [never] ? never : Child<Direct> | (P extends unknown ? InvalidNames<P> : never)

type Restriction<S> = S extends { readonly __effect_qb_unavailable__: infer D extends string }
  ? [D] extends [never] ? never : Forbidden<D> : never
type Promote<B> = B extends Binding<infer Name, infer P, "local", infer Token>
  ? Binding<Name, P, "root", Token> : never

export type Declared<S, P extends Q.Plan.Any, L = Extract<Q.PlanRequirements<P>, Binding<string, unknown, "local", unknown>>> =
  S extends { readonly name: infer Name extends string }
    ? Binding<Name, P, Q.StatementOfPlan<P> extends Write ? "root" : "local",
        S extends { readonly __effect_qb_owner__: infer Token } ? Token : never>
      | (Q.StatementOfPlan<P> extends Write ? Promote<L> : L)
      | Restriction<S>
    : never

export type Unqualified<Source> = Source extends {
  readonly schemaName: "public" | undefined
  readonly baseName: infer Base extends string
} ? Source extends { readonly physicalBase: infer Physical extends string } ? Physical : Base
  : never

// A reference is meaningful only under the recursive definition that
// supplied it. Track the binding introducing it, including derived sources.
type Position = "direct" | "from" | "scalar" | "set" | "invalid"
export interface Reference<Name extends string, Via extends string, Where extends Position> {
  readonly recursiveReference: Name
  readonly via: Via
  readonly position: Where
}

type References<P extends Q.Plan.Any> = Extract<Q.PlanRequirements<P>, Reference<string, string, Position>>
type Moved<Refs, Via extends string, Where extends Position> =
  Refs extends Reference<infer Name, string, infer Prior>
    ? Reference<Name, Via, Prior extends "invalid" | "scalar" ? Prior : Where> : never

export type Embedded<P extends Q.Plan.Any> = Moved<References<P>, "", "scalar">

// Only PostgreSQL permits a recursive input in a derived or compound
// operand. Its aggregate and outer-join checks apply at that input's level.
type MovedInput<P extends Q.Plan.Any, Via extends string, Where extends Position> =
  [References<P>] extends [never] ? never
    : Moved<References<P>, Via, [InvalidStep<P, string> | (References<P>["via"] & OptionalNames<P>)] extends [never] ? Where : "invalid">

export type From<S, P extends Q.Plan.Any> =
  S extends { readonly name: infer Name extends string }
    ? S extends { readonly __effect_qb_definition__: true } ? never
      : MovedInput<P, Name, S extends { readonly kind: "cte" } ? "invalid" : "from">
    : never

export type SetReferences<L extends Q.Plan.Any, R extends Q.Plan.Any, Feature, Kind = "union"> =
  [References<L>] extends [never]
    ? MovedInput<R, "", "setAll" extends Feature ? "invalid" : Kind extends "except" ? "invalid" : "set">
    : MovedInput<L, "", "setAll" extends Feature ? "invalid" : [References<R>] extends [never] ? "set" : "invalid">

export type Local = Binding<string, unknown, "local", unknown> | Reference<string, string, Position>
export type Requirement = Local | Entry | Forbidden<string>

export type Issues<P extends Q.Plan.Any, D extends string> =
  [Extract<Q.PlanRequirements<P>, Requirement>] extends [never] ? never
    : P extends unknown
      ? Collision<P, D> | References<P>
        | Extract<D, Extract<Q.PlanRequirements<P>, Forbidden<string>>["invalidCte"]>
      : never

type Mixed<T, All = T> = T extends unknown ? [All] extends [T] ? false : true : never

type OptionalNames<P extends Q.Plan.Any, Available = Q.AvailableOfPlan<P>> = {
  [K in keyof Available]: Available[K] extends { readonly mode: "optional" } ? K : never
}[keyof Available]

type Operands<P extends Q.Plan.Any> = Q.SelectionOfPlan<P> | Q.ClauseInputs<P>
type InvalidStep<P extends Q.Plan.Any, Alias extends string, Refs = References<P>> =
  [Refs] extends [never] ? never
    : [Refs] extends [Reference<Alias, infer Via, "direct" | "from" | "set">]
      ? true extends Mixed<Via> ? "multiple"
        : [Refs] extends [Reference<Alias, string, "direct">]
          ? true extends Q.SelectionHasAggregate<Operands<P>, Q.ScopedNamesOfPlan<P>> ? "aggregate" : never
          : never
      : "placement"

export type StepConstraint<Seed extends Q.Plan.Any, Step extends Q.Plan.Any, Alias extends string> =
  [InvalidStep<Step, Alias> | SetIssue<Q.SelectionOfPlan<Seed>, Q.SelectionOfPlan<Step>, "standard">] extends [never]
    ? unknown : never

type Native<Kind> = Kind extends keyof typeof import("./recursive-step.js").nativeAliases
  ? (typeof import("./recursive-step.js").nativeAliases)[Kind] : Kind
type Wider<A, B> = A extends Expression.Any ? B extends Expression.Any
  ? Native<Expression.DbTypeOf<A>["kind"]> extends Native<PromotedBranch<Expression.DbTypeOf<A | B>>["kind"]> ? never : "postgres"
  : never : A extends object ? { [K in keyof A & keyof B]: Wider<A[K], B[K]> }[keyof A & keyof B] : never

type Window<Values> = 0 extends (1 & Values) ? never : Values extends Expression.Any ? Expression.KindOf<Values> extends "window" ? "sqlite" | "mysql" : never
  : Values extends object ? string extends keyof Values ? never : Window<Values[keyof Values]> : never

// PostgreSQL accepts ORDER BY and LIMIT on a parenthesized recursive
// operand. SQLite's wrapper would move the reference into a subquery.
export type Unavailable<Seed extends Q.Plan.Any, Step extends Q.Plan.Any, R = Q.PlanRequirements<Step>> =
  [References<Step>] extends [never] ? never :
    | Wider<Q.SelectionOfPlan<Seed>, Q.SelectionOfPlan<Step>>
    | ([Extract<References<Step>, { readonly position: "from" | "set" }>] extends [never] ? never : "mysql" | "sqlite")
    | ([Extract<R, { readonly orderBy: unknown } | { readonly page: string }>] extends [never] ? never : "mysql" | "sqlite")
    | ([Q.GroupedOfBranch<Step>] extends [never] ? never : "mysql" | "sqlite")
    | ([References<Step>["via"] & OptionalNames<Step>] extends [never] ? never : "postgres" | "mysql")
    | ("localDistinct" extends R ? "mysql" : never)
    | ([Extract<R, Binding<string, unknown, "local", unknown>>] extends [never] ? never : "sqlite")
    | Window<Operands<Step>>
