import { isDomain } from "./internal/datatypes/guards.js"
import { keyMatch, type MatchesKey, type RequiredMatch } from "./internal/key-proof.js"
import type { PredicateResult } from "./internal/query/dsl-selection-types.js"
import type { ClauseSource, ForeignColumn, SelectFromResult, TableBinding } from "./internal/query/dsl-source-types.js"
import type { Plan } from "./internal/query/plan.js"
import * as Scalar from "./internal/scalar.js"
import * as Table from "./internal/table-state.js"
import * as Query from "./standard/query.js"

type Predicate = Scalar.BooleanExpression<"scalar">
type Cardinality = "one" | "many"

/** Reusable arguments for ordinary joins. Cardinality describes the model and never changes SQL or row types. */
export interface Relation<
  From extends Table.AnyTable = Table.AnyTable,
  To extends Table.AnyTable = Table.AnyTable,
  On extends Predicate = Predicate,
  Kind extends Cardinality = Cardinality
> {
  readonly from: From
  readonly to: To
  readonly on: On
  readonly kind: Kind
}

type Name<T extends Table.AnyTable> = T[typeof Table.TypeId]["name"]
type InvalidReference<P extends Predicate, T extends Table.AnyTable> =
  | Exclude<Scalar.DependenciesOf<P>, Name<T>>
  | ForeignColumn<P, TableBinding<ClauseSource<T>>>

type InvalidLink<From extends Table.AnyTable, To extends Table.AnyTable, On extends Predicate> =
  | Extract<Name<From>, Name<To>>
  | InvalidReference<On, From | To>
  | (On extends unknown ? Exclude<Name<From | To>, Scalar.DependenciesOf<On>> : never)

// A structural relation can be copied with a different predicate. Check every
// possible link both at definition time and when building a subquery.
type Checked<Link extends Omit<Relation, "kind">> = Link & (
  [Link extends unknown ? InvalidLink<Link["from"], Link["to"], Link["on"]> : never] extends [never] ? unknown : {
    readonly __effect_qb_error__: "effect-qb: relation.on must reference exactly the two declared tables"
    readonly __effect_qb_hint__: "Give self-joins distinct aliases and use the aliased columns in on"
  }
)

const checkPredicate = (relation: Omit<Relation, "kind">, value: Predicate, clause: "on" | "filter") => {
  const from = relation.from[Table.TypeId].name
  const to = relation.to[Table.TypeId].name
  const state = value?.[Scalar.TypeId]
  if (state?.kind !== "scalar") throw new Error("A relation requires a scalar Boolean predicate")
  let db: Scalar.DbType.Any = state.dbType
  while (isDomain(db)) db = db.base
  if (db.family !== "boolean" && db.family !== "null") throw new Error("A relation requires a Boolean predicate")
  const names = Object.keys(state.dependencies)
  if (names.some(name => name !== from && name !== to)) throw new Error("Predicate references a source outside the relation")
  if (clause === "on" && (from === to || !names.includes(from) || !names.includes(to))) {
    throw new Error("Relation.on must reference both tables. Use distinct aliases for a self-join")
  }
}

const define = <Kind extends Cardinality>(kind: Kind) =>
  <From extends Table.AnyTable, To extends Table.AnyTable, On extends Predicate>(
    link: Checked<{ readonly from: From; readonly to: To; readonly on: On }>
  ): Relation<From, To, On, Kind> => {
    checkPredicate(link, link.on, "on")
    return Object.freeze({ kind, from: link.from, to: link.to, on: link.on })
  }

/** Describe a to-one association. Enforce uniqueness with a database constraint. */
export const one = define("one")
/** Describe a to-many association. Joining it preserves every matching row. */
export const many = define("many")

export interface CheckedOne<From extends Table.AnyTable, To extends Table.AnyTable, On extends Predicate>
  extends Relation<From, To, On, "one"> {
  /** Every source row matches under the declared, enforced foreign key. */
  readonly required: RequiredMatch<From, To, On>
}

/**
 * Require equality on every column of an immediate primary or unique key.
 * Extra filters preserve uniqueness but can turn a required match into an optional one.
 */
export const checkedOne = <From extends Table.AnyTable, To extends Table.AnyTable, On extends Predicate>(
  link: Checked<{ readonly from: From; readonly to: To; readonly on: On }> &
    ([MatchesKey<From, To, On>] extends [true] ? unknown : {
      readonly __effect_qb_error__: "effect-qb: checkedOne requires equality on a full immediate key of the target"
    })
): CheckedOne<From, To, On> => {
  checkPredicate(link, link.on, "on")
  const { from, to, on } = link
  const match = keyMatch(from, to, on)
  if (!match) throw new Error("checkedOne requires equality on a full immediate key of the target")
  return Object.freeze({ kind: "one", from, to, on, required: (match === "required") as RequiredMatch<From, To, On> })
}

type Filter<R extends Relation, P extends Predicate> = (to: R["to"]) => P &
  ([InvalidReference<NoInfer<P>, R["from"] | R["to"]>] extends [never] ? unknown : never)

// Keep the full nested plan so the outer query still checks scope, dialect,
// required features and parameters from the relation and its filter.
type Projection = ReturnType<typeof Query.select<{ readonly matched: ReturnType<typeof Query.literal<null>> }>>
type Match<R extends Relation, P extends Predicate> = ReturnType<typeof Query.exists<
  PredicateResult<SelectFromResult<Projection, ClauseSource<R["to"]>>,
    [P] extends [never] ? R["on"] : ReturnType<typeof Query.and<readonly [R["on"], P]>>>
>>

// The overloads carry the concrete plan dialect and Boolean types. The shared
// implementation only sees their erased table and predicate constraints.
const asExists = Query.exists as (plan: Plan.Any) => Predicate
const isDistinct = Query.isDistinctFrom as (predicate: Predicate, expected: true) => Predicate

type RuntimeFilter = (to: Table.AnyTable) => Predicate
const matching = (relation: Relation, mode: "exists" | "none" | "every", filter?: RuntimeFilter) => {
  let condition = relation.on
  checkPredicate(relation, condition, "on")
  if (filter !== undefined) {
    const predicate = filter(relation.to)
    checkPredicate(relation, predicate, "filter")
    condition = Query.and(condition, mode === "every" ? isDistinct(predicate, true) : predicate)
  } else if (mode === "every") {
    throw new Error("Relation.every requires a filter")
  }
  // EXISTS ignores the projection. NULL avoids an extra bind on all engines.
  const subquery: Projection = Query.select({ matched: Query.literal(null) })
  const match = asExists(subquery.pipe(Query.from(relation.to), Query.where(condition)))
  return mode === "exists" ? match : Query.not(match)
}

/** True if at least one related row satisfies the optional filter. */
export function exists<R extends Relation, P extends Predicate = never>(
  relation: Checked<R>, filter?: Filter<R, P>
): Match<R, P>
export function exists(relation: Relation, filter?: RuntimeFilter): unknown {
  return matching(relation, "exists", filter)
}

/** True if no related row satisfies the optional filter. */
export function none<R extends Relation, P extends Predicate = never>(
  relation: Checked<R>, filter?: Filter<R, P>
): ReturnType<typeof Query.not<Match<R, P>>>
export function none(relation: Relation, filter?: RuntimeFilter): unknown {
  return matching(relation, "none", filter)
}

/** True for an empty relation. Both FALSE and SQL NULL are counterexamples. */
export function every<R extends Relation, P extends Predicate>(
  relation: Checked<R>, filter: Filter<R, P>
): ReturnType<typeof Query.not<Match<R, ReturnType<typeof Query.isDistinctFrom<P, true>>>>>
export function every(relation: Relation, filter: RuntimeFilter): unknown {
  return matching(relation, "every", filter)
}
