import type * as Schema from "effect/Schema"

import { applicationProjection } from "./projection-model.js"
import type * as Query from "./query/plan.js"

const applications = /*#__PURE__*/ new WeakMap<Query.Plan.Any, ReturnType<typeof applicationProjection>>()

// Asking for a result schema never needs the driver layout, decoder or its
// error paths. Reuse the same application schema if the row is later decoded.
export const applicationOf = (plan: Query.Plan.Any): ReturnType<typeof applicationProjection> => {
  const cached = applications.get(plan)
  if (cached) return cached
  const application = applicationProjection(plan)
  applications.set(plan, application)
  return application
}

/** Schema of an application's decoded query result row. No driver or renderer needed. */
export const resultSchema = <P extends Query.Plan.Any>(plan: P): Schema.Codec<Query.ResultRow<P>> =>
  applicationOf(plan).schema as Schema.Codec<Query.ResultRow<P>>
