import { projectionColumns, type ProjectionOrigin } from "../internal/projection-model.js"
import type { Plan } from "../internal/query/plan.js"
import type * as Expression from "../internal/scalar.js"

export * from "../internal/query/analysis.js"

/** Result shape without retaining expressions, values or codecs in tooling output. */
export interface Projection {
  readonly alias: string
  readonly path: readonly string[]
  readonly databaseType: string
  readonly nullability: Expression.Nullability
  readonly origin: ProjectionOrigin
}

export const projections = (plan: Plan.Any): readonly Projection[] =>
  projectionColumns(plan).map(({ alias, path, dbType, nullability, origin }) =>
    ({ alias, path: [...path], databaseType: dbType.kind, nullability, origin: { ...origin } }))
