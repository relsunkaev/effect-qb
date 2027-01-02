import { Config, type Configurable, type Guarded } from "../internal/execution/contract.js"
import { requireMutationFilter } from "../internal/execution/options.js"
import type * as Scalar from "../internal/scalar.js"
import type { OrderingInputPlan, OrderingModifier, OrderingResult, PageConstraint } from "../internal/query/dsl-selection-types.js"
import { connectedJoin } from "../internal/query/checked-joins.js"
import type { DeterministicPage } from "../internal/query/pagination.js"
import * as CoreQuery from "../internal/query/plan.js"
import { deterministic, inspect } from "../internal/query/project-policy.js"
import { rowBounds } from "../internal/query/row-count.js"
import * as Native from "./query.js"

/** Use only a subquery proved to return at most one row. Does not add a LIMIT. */
export const strictScalar = <P extends CoreQuery.Plan.Any>(
  plan: P & Parameters<typeof Native.scalar<NoInfer<P>>>[0] & ("many" extends CoreQuery.RowCount<P> ? never : unknown)
): ReturnType<typeof Native.scalar<P>> => {
  if (rowBounds(plan)[1] > 1) throw new TypeError("strictScalar requires at most one row")
  return Native.scalar<P>(plan)
}

export { returningPreserved, type ReturningPreserved } from "../internal/query/returning-preserved.js"
export { connectedJoin, requireSingleSource } from "../internal/query/checked-joins.js"
export { requireDeterministicOrder, pageCursor, type OrderedPlan, type CursorValues, type PageCursor, type OrderCheck } from "../internal/query/pagination.js"
export { requireBoundColumns } from "../internal/query/scoped-source.js"

/** A project owns its policy. No process-wide switches or changes to SQL. */
export interface Policies {
  readonly mutationFilter?: boolean
  readonly connectedJoins?: boolean
  readonly deterministicPagination?: boolean
  readonly strictScalar?: boolean
}

const join = <K extends "inner" | "left" | "right" | "full">(kind: K) =>
  <S extends CoreQuery.SourceLike, On extends Scalar.BooleanExpression<"scalar">>(
    source: S, on: Parameters<typeof connectedJoin<K, S, On>>[2]
  ): ReturnType<typeof connectedJoin<K, S, On>> => connectedJoin<K, S, On>(kind, source, on)

type OrderedInput<P extends CoreQuery.Plan.Any, K extends "limit" | "offset", V extends Scalar.Any> =
  OrderingInputPlan<P, K, "standard"> & PageConstraint<P, K, V> &
  NoInfer<DeterministicPage<OrderingResult<P, K, V>, "postgres">>

interface Ordered<K extends "limit" | "offset", V extends Scalar.Any> {
  <P extends CoreQuery.Plan.Any>(plan: OrderedInput<P, K, V>): NoInfer<OrderingResult<P, K, V>>
}

const ordered = <K extends "limit" | "offset", V extends Scalar.Any>(
  apply: OrderingModifier<K, "standard", V>
): Ordered<K, V> =>
  <P extends CoreQuery.Plan.Any>(plan: OrderedInput<P, K, V>): NoInfer<OrderingResult<P, K, V>> => {
    const result = apply<P>(plan)
    if (!deterministic(CoreQuery.getAst(result))) throw new TypeError("Pagination requires an ORDER BY covering a unique key")
    return result
  }

const limit = <V extends CoreQuery.NumericExpressionInput>(value: Parameters<typeof Native.limit<V>>[0]) =>
  ordered(Native.limit<V>(value))
const offset = <V extends CoreQuery.NumericExpressionInput>(value: Parameters<typeof Native.offset<V>>[0]) =>
  ordered(Native.offset<V>(value))

type Enabled<C, K extends keyof Policies> = true extends (C extends unknown ? K extends keyof C ? C[K] : false : never)
  ? true : false

type Overrides<C> = (Enabled<C, "strictScalar"> extends true ? { readonly scalar: typeof strictScalar } : {}) &
  (Enabled<C, "connectedJoins"> extends true ? {
    readonly innerJoin: ReturnType<typeof join<"inner">>
    readonly leftJoin: ReturnType<typeof join<"left">>
    readonly rightJoin: ReturnType<typeof join<"right">>
    readonly fullJoin: ReturnType<typeof join<"full">>
  } : {}) &
  (Enabled<C, "deterministicPagination"> extends true ? {
    readonly limit: typeof limit
    readonly offset: typeof offset
  } : {})

export type ProjectQuery<C extends Policies> = Omit<typeof Native, keyof Overrides<C>> & Overrides<C>

export type ProjectExecutor<C extends Policies, E extends Configurable> =
  Enabled<C, keyof Policies> extends true
    ? Guarded<E, false, Enabled<C, "mutationFilter">, Enabled<C, "deterministicPagination">,
        (Enabled<C, "strictScalar"> extends true ? "multiRowScalar" : never) |
        (Enabled<C, "connectedJoins"> extends true ? "disconnectedJoin" : never)> : E

export interface Project<C extends Policies> {
  readonly Query: ProjectQuery<C>
  readonly executor: <E extends Configurable>(executor: E) => NoInfer<ProjectExecutor<C, E>>
}

/** Configure once, then export the project's Query and wrapped executor. */
export const project = <const C extends Policies>(options: C & Record<Exclude<keyof C, keyof Policies>, never>): Project<C> => {
  const policy: Policies = { ...options }
  for (const [key, value] of Object.entries(policy)) {
    if (!["mutationFilter", "strictScalar", "connectedJoins", "deterministicPagination"].includes(key) || typeof value !== "boolean") {
      throw new TypeError("Invalid query policy: " + key)
    }
  }
  const Query = {
    ...Native,
    ...(policy.strictScalar && { scalar: strictScalar }),
    ...(policy.connectedJoins && {
      innerJoin: join("inner"), leftJoin: join("left"), rightJoin: join("right"), fullJoin: join("full")
    }),
    ...(policy.deterministicPagination && { limit, offset })
  }
  return {
    Query: Object.freeze(Query) as unknown as ProjectQuery<C>,
    executor<E extends Configurable>(executor: E): ProjectExecutor<C, E> {
      const base = policy.mutationFilter ? requireMutationFilter(executor) : executor
      if (!policy.connectedJoins && !policy.strictScalar && !policy.deterministicPagination) return base as ProjectExecutor<C, E>
      return base[Config].configure(settings => ({
        ...settings,
        policies: [...settings.policies, { name: "project", inspect: (plan, dialect) => inspect(policy, plan, dialect) }]
      })) as ProjectExecutor<C, E>
    }
  }
}
