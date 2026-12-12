/** SQLite-specific JSON expression helpers. Portable JSON helpers are exported from `effect-qb`. */
import { json } from "./internal/dsl.js"

export const insert: typeof json.insert = json.insert
export const typeOf: typeof json.typeOf = json.typeOf
export const length: typeof json.length = json.length
export const stripNulls: typeof json.stripNulls = json.stripNulls
export const pathMatch: typeof json.pathMatch = json.pathMatch

export const concat: typeof json.concat = json.concat
export const merge: typeof json.merge = json.merge
