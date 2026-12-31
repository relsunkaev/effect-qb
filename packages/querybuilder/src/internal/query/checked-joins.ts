import { fullJoin, innerJoin, leftJoin, rightJoin } from "../../standard/internal/dsl.js"
import type * as Expr from "../expression-ast.js"
import { groupingKeyOfExpression } from "../grouping-key.js"
import { type CoversKey, type EqualityColumns, type HasImmediateKey, equalityColumns, matchesKey } from "../key-proof.js"
import { flattenSelection } from "../projections.js"
import * as RowSet from "../row-set.js"
import * as Scalar from "../scalar.js"
import * as Table from "../table-state.js"
import type * as Ast from "./ast.js"
import type { JoinInputPlan, JoinResult } from "./dsl-selection-types.js"
import type { ClauseSource, ClauseTableTypeId, JoinIssue, TableBinding } from "./dsl-source-types.js"
import * as Q from "./plan.js"
import type { Write } from "./preserved-write.js"
import { rowBounds, selectionCardinality } from "./row-count.js"
import { expressionNode } from "./visitor.js"

type Kind = Exclude<Ast.JoinKind, "cross">
type Predicate = Scalar.BooleanExpression<"scalar">

// Each OR branch must connect both sides. In a conjunction a single such
// condition suffices. Two independent filters do not establish a connection.
type Linked<Deps, Left, Right> =
  [Extract<Deps, Left>] extends [never] ? false : [Right] extends [Deps] ? true : false

type BinaryLink<A, B, Left, Right> = A extends Scalar.Any ? B extends Scalar.Any
  ? Linked<Scalar.DependenciesOf<A | B>, Left, Right> : false : false

type Connects<P, Left, Right, Negated extends boolean = false> =
  P extends { readonly [Expr.TypeId]: Expr.UnaryNode<"not", infer V> }
    ? Connects<V, Left, Right, Negated extends true ? false : true> :
  P extends { readonly [Expr.TypeId]: Expr.VariadicNode<infer Op extends "and" | "or", infer Terms> }
    ? number extends Terms["length"] ? false
      : { [I in keyof Terms]: [Connects<Terms[I], Left, Right, Negated>] extends [true] ? true : false }[number] extends infer Tests
        ? Op extends (Negated extends true ? "or" : "and")
          ? true extends Tests ? true : false
          : false extends Tests ? false : true
        : false
    : P extends { readonly [Expr.TypeId]: Expr.BinaryNode<Expr.BinaryKind, infer A, infer B> }
      ? BinaryLink<A, B, Left, Right>
      : P extends Scalar.Any ? Linked<Scalar.DependenciesOf<P>, Left, Right> : false

const connects = (on: Scalar.Any, left: object, right: string, negated = false): boolean => {
  const node = expressionNode(on)
  if (node.kind === "not") return connects(node.value, left, right, !negated)
  if (node.kind === "and" || node.kind === "or") {
    const test = (term: Scalar.Any) => connects(term, left, right, negated)
    return (node.kind === "and") !== negated ? node.values.some(test) : node.values.every(test)
  }
  const dependencies = on[Scalar.TypeId].dependencies
  return Object.hasOwn(dependencies, right) && Object.keys(dependencies).some(name => Object.hasOwn(left, name))
}

type JoinedSource<S, P extends Q.Plan.Any> =
  S extends { readonly kind: "lateral"; readonly columns: infer Columns }
    ? S & { readonly [ClauseTableTypeId]: Q.LateralWitnessKeys<Columns, P> }
    : S

/** Require an ON condition relating this source to one already in scope.
 * Use crossJoin when a Cartesian product is intentional. */
export function connectedJoin<K extends Kind, S extends Q.SourceLike, On extends Predicate>(
  kind: K, source: S, on: On & ([JoinIssue<On, TableBinding<ClauseSource<S>>>] extends [never] ? unknown : never)
): <P extends Q.Plan.Any>(
  plan: JoinInputPlan<P, ClauseSource<S>, "standard", On> &
    (Extract<K, "right" | "full"> extends never ? unknown : [Q.SourceRequiredOf<S>] extends [never] ? unknown : never) &
    ([Connects<On, keyof Q.AvailableOfPlan<P>, Q.SourceNameOf<S>>] extends [true] ? unknown : never)
) => JoinResult<P, K, JoinedSource<ClauseSource<S>, P>, On>
export function connectedJoin(kind: Kind, source: Q.SourceLike, on: Predicate): unknown {
  const join = { inner: innerJoin, left: leftJoin, right: rightJoin, full: fullJoin }[kind] as
    (source: Q.SourceLike, on: Predicate) => (plan: Q.Plan.Any) => Q.Plan.Any
  const apply = join(source, on)
  return (plan: Q.Plan.Any) => {
    const next = apply(plan)
    const added = Q.getAst(next).joins.at(-1)!
    if (!added.on || !connects(added.on, plan[RowSet.TypeId].available, added.tableName)) {
      throw new TypeError("A connected join needs a condition between both sides. Use crossJoin for a Cartesian product.")
    }
    return next
  }
}

type TableOf<T> = T extends Write<infer Target, unknown> ? Target : Extract<T, Table.AnyTable>
type WhereColumns<F extends Table.AnyTable, S, R> =
  R extends { readonly writeWhere: infer P } ? EqualityColumns<F, S, P> : never

// A grouped subquery has at most one row per complete group. Match the
// projected names back to their source expressions before comparing keys.
type GroupMatch<P extends Q.Plan.Any, Columns, Selection = Q.SelectionOfPlan<P>> =
  [Q.GroupedOfBranch<P>] extends [never] ? false :
  string extends Q.GroupedOfBranch<P> ? false :
  [Q.GroupedOfBranch<P>] extends [{
    [K in keyof Selection & string]: Selection[K] extends Scalar.Any
      ? Q.SelectionProjectionEntries<Selection[K], [K]>["alias"] extends Columns
        ? Q.GroupingKeyOfExpression<Selection[K]> : never
      : never
  }[keyof Selection & string]] ? true : false

type Reduced<P extends Q.Plan.Any, Names> = P extends unknown
  ? "many" extends Q.RowCount<P>
    ? "opaque" extends Q.PlanRequirements<P> ? false : GroupMatch<P, Names>
    : true
  : never

type Proved<F extends Table.AnyTable, S, On, R, Names = WhereColumns<F, S, R> | EqualityColumns<F, S, On>> =
  S extends Table.AnyTable ? HasImmediateKey<S, Extract<Names, string>>
    : S extends { readonly keys: infer Keys; readonly schemaName: unknown } ? CoversKey<Keys, Names>
    : S extends { readonly kind: "derived" | "cte" | "lateral"; readonly plan: infer Inner extends Q.Plan.Any }
      ? S extends { readonly recursive: true } ? false : Reduced<Inner, Names>
    : S extends { readonly kind: "values"; readonly [Q.QueryTypeId]?: { readonly inputs: readonly [unknown] } }
      ? typeof Q.QueryTypeId extends keyof S ? true : false : false

type Unproved<F extends Table.AnyTable, Sources, R> =
  Sources extends { readonly writeSource: infer S; readonly writeOn: infer On }
    ? [Proved<F, S, On, R>] extends [true] ? never : S
    : never

type OtherTargets<F extends Table.AnyTable, All extends Table.AnyTable> =
  All extends unknown ? Q.SourceNameOf<F> extends Q.SourceNameOf<All> ? never :
    { readonly writeSource: All; readonly writeOn: never } : never

// Every target must see at most one match in *each* other input. Inspect
// branches separately so independent alternatives cannot finish a key.
type WriteIssue<P extends Q.Plan.Any, F extends Table.AnyTable = TableOf<Q.MutationTargetOfPlan<P>>,
  All extends Table.AnyTable = F, R = Q.PlanRequirements<P>> =
  Q.StatementOfPlan<P> extends "update" | "delete" | "merge"
    ? [Q.OutstandingOfPlan<P>] extends [never] ? [F] extends [never] ? P
      : F extends unknown ? Unproved<F, R | OtherTargets<F, All>, R> : never
      : P
    : P

type Issue<P extends Q.Plan.Any> = P extends unknown ? WriteIssue<P> : never

const isTable = (value: unknown): value is Table.AnyTable =>
  (typeof value === "function" || typeof value === "object" && value !== null) && Table.TypeId in value

const reduced = (source: unknown, target: Table.AnyTable, predicates: readonly Scalar.Any[]): boolean => {
  if (!source || typeof source !== "object" || !("kind" in source)) return false
  if (source.kind === "values" && "rows" in source) return Array.isArray(source.rows) && source.rows.length === 1
  if (!(source.kind === "derived" || source.kind === "cte" || source.kind === "lateral") ||
    !("plan" in source) || ("recursive" in source && source.recursive)) return false
  const plan = source.plan as Q.Plan.Any
  const ast = Q.getAst(plan)
  if (rowBounds(plan)[1] <= 1) return true
  if (ast.kind !== "select" || !ast.groupBy.length || selectionCardinality(plan).opaque ||
    !("name" in source) || typeof source.name !== "string") return false
  const names = equalityColumns(target, { name: source.name }, predicates)
  const keys = new Set(flattenSelection(ast.select)
    .filter(field => names.has(field.alias)).map(field => groupingKeyOfExpression(field.expression)))
  return ast.groupBy.every(value => keys.has(groupingKeyOfExpression(value)))
}

/** Check source multiplicity on a fully composed write without changing its SQL.
 * Each input must match an entire immediate key or be reduced to at most one row. */
export const requireSingleSource = <P extends Q.Plan.Any>(
  plan: P & NoInfer<[Issue<P>] extends [never] ? unknown : {
    readonly __effect_qb_error__: "effect-qb: prove one source per target with a full key match or a reduced source"
  }>
): P => {
  const ast = Q.getAst(plan)
  if (!ast.target || !(ast.kind === "update" || ast.kind === "delete" || ast.kind === "merge")) {
    throw new TypeError("requireSingleSource expects an UPDATE, DELETE or MERGE")
  }
  if (Q.currentRequiredList(plan[RowSet.TypeId].required).length) throw new TypeError("Missing write source")
  const targets = ast.targets ?? [ast.target]
  const where = ast.where.map(clause => clause.predicate)
  for (const { source: target, tableName } of targets) {
    if (!isTable(target)) throw new TypeError("Missing write target")
    const check = (input: Ast.FromClause | Ast.JoinClause, on?: Scalar.Any) => {
      const source = input.source
      const predicates = on ? [on, ...where] : where
      const ok = isTable(source) ? matchesKey(target, source, predicates) : reduced(source, target, predicates)
      if (!ok) throw new TypeError(`Cannot prove at most one row from '${input.tableName}' per '${tableName}'`)
    }
    for (const other of targets) if (other.tableName !== tableName) check(other)
    if (ast.using) check(ast.using, ast.merge?.on)
    for (const clause of ast.fromSources ?? []) check(clause)
    for (const join of ast.joins) check(join, join.on)
  }
  return plan
}
