import type { EffectCte } from "../internal/query/cte-types.js"
import type { WithPlanRequirements } from "../internal/query/dsl-selection-types.js"
import { getAst, getQueryState, makeRuntimePlan, type Plan, type PlanDialectOf, type SourceRequirements, type StatementOfPlan } from "../internal/query/plan.js"
import * as RowSet from "../internal/row-set.js"

/** Attach a PostgreSQL write CTE without reading a nonexistent RETURNING result. */
export const withEffect = <C extends EffectCte<Plan.Any, string>>(
  cte: C & (PlanDialectOf<C["plan"]> extends "standard" | "postgres" ? unknown : never)
) =>
  <P extends Plan.Any>(
    plan: P & (StatementOfPlan<P> extends "select" | "set" | "insert" | "update" | "delete" ? unknown : never)
  ): WithPlanRequirements<P, SourceRequirements<C>> => {
    const ast = getAst(plan)
    const dialect = cte.plan?.[RowSet.TypeId]?.dialect
    if (dialect === "mysql" || dialect === "sqlite") throw new TypeError("withEffect requires a PostgreSQL-compatible write")
    if (cte.effectOnly !== true || !["select", "set", "insert", "update", "delete"].includes(ast.kind)) {
      throw new TypeError("withEffect requires a query and a modifying CTE without RETURNING")
    }
    const effect = {
      ...cte, effectOnly: false, columns: {}, baseName: cte.name, dialect
    }
    return makeRuntimePlan(plan[RowSet.TypeId], {
      ...ast, effectCtes: [...ast.effectCtes ?? [], effect]
    }, getQueryState(plan))
  }
