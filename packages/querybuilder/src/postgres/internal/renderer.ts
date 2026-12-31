import type * as Query from "../../internal/query/plan.js"
import type * as Expression from "../../internal/scalar.js"
import type * as Casing from "../../internal/casing.js"
import { renderPostgresDdlLiteral } from "../../internal/dialect-renderers/postgres.js"
import { renderPlan } from "../../internal/sql-fragment.js"
import { postgresDialect } from "./dialect.js"
import type { Projection } from "../../internal/projections.js"

/**
 * Minimal rendered-query payload produced by the built-in Postgres renderer.
 *
 * The public `Renderer` wrapper adds dialect branding and validates projection
 * metadata before exposing the final `RenderedQuery`.
 */
export interface PostgresRenderResult {
  readonly sql: string
  readonly params: readonly unknown[]
  readonly projections: readonly Projection[]
  readonly valueMappings?: Expression.DriverValueMappings
}

export interface PostgresRenderOptions {
  readonly valueMappings?: Expression.DriverValueMappings
  readonly casing?: Casing.Options
}

/**
 * Renders the current query AST into Postgres SQL plus bind parameters.
 */
export const renderPostgresPlan = <PlanValue extends Query.Plan.Any>(
  plan: Query.DialectCompatiblePlan<PlanValue, "postgres">,
  options: PostgresRenderOptions = {}
): PostgresRenderResult =>
  renderPlan(plan as Query.Plan.Any, postgresDialect, options)

/** CREATE VIEW does not accept driver placeholders. Inline values at the literal boundary. */
export const renderPostgresView = (
  plan: Query.Plan.Any,
  options: PostgresRenderOptions = {}
): PostgresRenderResult => {
  const result = renderPlan(plan, { ...postgresDialect, renderLiteral: renderPostgresDdlLiteral }, { ...options, projection: "server" })
  if (result.params.length > 0) throw new Error("Cannot use bound parameters in a view")
  return result
}
