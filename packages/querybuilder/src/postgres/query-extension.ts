/**
 * Postgres-only query extensions.
 * Portable builders: import { Query } from "effect-qb".
 * Source: ../standard/query.ts
 */
import { generateSeries as series, type PublicGenerateSeriesApi } from "./internal/dsl.js"
export { distinctOn, onConflict } from "./internal/dsl.js"
export const generateSeries: PublicGenerateSeriesApi = series as PublicGenerateSeriesApi
export {
  conflictIndex, type ConflictIndex,
  externalConflictIndex, type ExternalConflictIndex,
  conflictConstraint, type ConflictConstraint
} from "../internal/query/conflict-reference.js"
export { withEffect } from "./with-effect.js"
