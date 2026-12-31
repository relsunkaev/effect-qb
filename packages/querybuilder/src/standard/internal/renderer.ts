import type * as Query from "../../internal/query/plan.js"
import type * as Expression from "../../internal/scalar.js"
import type * as Casing from "../../internal/casing.js"
import { renderPlan } from "../../internal/sql-fragment.js"
import type { Projection } from "../../internal/projections.js"
import { standardDialect } from "../dialect.js"

export interface StandardRenderResult {
  readonly sql: string
  readonly params: readonly unknown[]
  readonly projections: readonly Projection[]
  readonly valueMappings?: Expression.DriverValueMappings
}

export interface StandardRenderOptions {
  readonly valueMappings?: Expression.DriverValueMappings
  readonly casing?: Casing.Options
}

export const renderStandardPlan = <PlanValue extends Query.Plan.Any>(
  plan: Query.DialectCompatiblePlan<PlanValue, "standard">,
  options: StandardRenderOptions = {}
): StandardRenderResult =>
  renderPlan(plan as Query.Plan.Any, standardDialect, options)
