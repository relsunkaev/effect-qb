/** MySQL-specific JSON expression helpers. Portable JSON helpers are exported from `effect-qb`. */

export {
  jsonConcat as concat,
  jsonLength as length,
  jsonMerge as merge,
  jsonPathMatch as pathMatch,
  jsonStripNulls as stripNulls,
  jsonTypeOf as typeOf
} from "./internal/dsl.js"
