import { jsonb } from "./json.js"

export { jsonbMatchesSchema as matchesSchema } from "./internal/json-schema.js"

/** Postgres jsonb-only helpers for containment, mutation, wildcard paths, and SQL/JSON path predicates. */
export { jsonb }
export const key: typeof jsonb.key = jsonb.key
export const index: typeof jsonb.index = jsonb.index
export const wildcard: typeof jsonb.wildcard = jsonb.wildcard
export const slice: typeof jsonb.slice = jsonb.slice
export const descend: typeof jsonb.descend = jsonb.descend
export const get: typeof jsonb.get = jsonb.get
export const access: typeof jsonb.access = jsonb.access
export const traverse: typeof jsonb.traverse = jsonb.traverse
export const text: typeof jsonb.text = jsonb.text
export const accessText: typeof jsonb.accessText = jsonb.accessText
export const traverseText: typeof jsonb.traverseText = jsonb.traverseText
export const contains: typeof jsonb.contains = jsonb.contains
export const containedBy: typeof jsonb.containedBy = jsonb.containedBy
export const hasKey: typeof jsonb.hasKey = jsonb.hasKey
export const keyExists: typeof jsonb.keyExists = jsonb.keyExists
export const hasAnyKeys: typeof jsonb.hasAnyKeys = jsonb.hasAnyKeys
export const hasAllKeys: typeof jsonb.hasAllKeys = jsonb.hasAllKeys
export const delete_: typeof jsonb.delete = jsonb.delete
export { delete_ as delete }
export const remove: typeof jsonb.remove = jsonb.remove
export const set: typeof jsonb.set = jsonb.set
export const insert: typeof jsonb.insert = jsonb.insert
export const concat: typeof jsonb.concat = jsonb.concat
export const merge: typeof jsonb.merge = jsonb.merge
export const buildObject: typeof jsonb.buildObject = jsonb.buildObject
export const buildArray: typeof jsonb.buildArray = jsonb.buildArray
export const toJsonb: typeof jsonb.toJsonb = jsonb.toJsonb
export const typeOf: typeof jsonb.typeOf = jsonb.typeOf
export const length: typeof jsonb.length = jsonb.length
export const keys: typeof jsonb.keys = jsonb.keys
export const stripNulls: typeof jsonb.stripNulls = jsonb.stripNulls
export const pathExists: typeof jsonb.pathExists = jsonb.pathExists
export const pathMatch: typeof jsonb.pathMatch = jsonb.pathMatch

export const focus: typeof jsonb.focus = jsonb.focus
export const replace: typeof jsonb.replace = jsonb.replace
