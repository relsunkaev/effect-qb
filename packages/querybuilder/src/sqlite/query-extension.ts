/**
 * SQLite-only query extensions.
 * Portable builders: import { Query } from "effect-qb".
 * Source: ../standard/query.ts
 */
export { onConflict } from "./internal/dsl.js"
export {
  conflictIndex, type ConflictIndex,
  externalConflictIndex, type ExternalConflictIndex
} from "../internal/query/conflict-reference.js"
