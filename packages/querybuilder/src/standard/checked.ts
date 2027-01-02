import type * as CoreQuery from "../internal/query/plan.js"
import { rowBounds } from "../internal/query/row-count.js"
import { scalar as scalarSubquery } from "./internal/dsl.js"

/** Use only a subquery proved to return at most one row. Does not add a LIMIT. */
export const strictScalar = <P extends CoreQuery.Plan.Any>(
  plan: P & Parameters<typeof scalarSubquery<NoInfer<P>>>[0] & ("many" extends CoreQuery.RowCount<P> ? never : unknown)
): ReturnType<typeof scalarSubquery<P>> => {
  if (rowBounds(plan)[1] > 1) throw new TypeError("strictScalar requires at most one row")
  return scalarSubquery<P>(plan)
}

export { returningPreserved, type ReturningPreserved } from "../internal/query/returning-preserved.js"
export { connectedJoin, requireSingleSource } from "../internal/query/checked-joins.js"
export { requireDeterministicOrder, pageCursor, type OrderedPlan, type CursorValues, type PageCursor, type OrderCheck } from "../internal/query/pagination.js"
export { requireBoundColumns } from "../internal/query/scoped-source.js"
