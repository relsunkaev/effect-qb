import type * as Query from "../../internal/query/plan.js"
import type * as Expression from "../../internal/scalar.js"
import type * as Casing from "../../internal/casing.js"
import { renderPlan } from "../../internal/sql-fragment.js"
import { mysqlDialect } from "./dialect.js"
import type { Projection } from "../../internal/projections.js"

/**
 * Internal rendered-query payload produced by the built-in MySQL renderer.
 */
export interface MysqlRenderResult {
  readonly sql: string
  readonly params: readonly unknown[]
  readonly projections: readonly Projection[]
  readonly valueMappings?: Expression.DriverValueMappings
}

export interface MysqlRenderOptions {
  readonly valueMappings?: Expression.DriverValueMappings
  readonly casing?: Casing.Options
}

/**
 * Renders the current query AST into MySQL-shaped SQL plus bind parameters.
 */
export const renderMysqlPlan = <PlanValue extends Query.Plan.Any>(
  plan: Query.DialectCompatiblePlan<PlanValue, "mysql">,
  options: MysqlRenderOptions = {}
): MysqlRenderResult =>
  renderPlan(plan as Query.Plan.Any, mysqlDialect, options)
