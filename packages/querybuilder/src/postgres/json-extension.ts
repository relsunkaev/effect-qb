import { json } from "./json.js"

export { jsonMatchesSchema as matchesSchema } from "./internal/json-schema.js"

/** Removes null object fields using Postgres json/jsonb strip-null functions. */
export const stripNulls: typeof json.stripNulls = json.stripNulls

/** Evaluates a Postgres SQL/JSON path predicate with the @@ operator. */
export const pathMatch: typeof json.pathMatch = json.pathMatch

export { concat, merge } from "./jsonb.js"
