/**
 * MySQL-only query extensions.
 * Portable builders: import { Query } from "effect-qb".
 * Source: ../standard/query.ts
 */
import type { ConflictModifier, UpdateValuesNonEmptyConstraint } from "../internal/query/dsl-source-types.js"
import { lock, onConflict } from "./internal/dsl.js"

export type InsertModifier<Options> = ConflictModifier<undefined, Options>

/** INSERT IGNORE can suppress errors beyond duplicate keys. */
export const insertIgnore: InsertModifier<{}> = /* @__PURE__ */ onConflict(undefined)

/** Any primary or unique key may trigger the update. MySQL accepts no arbiter. */
export const onDuplicateKeyUpdate = <const U extends Record<string, unknown>>(
  update: U & UpdateValuesNonEmptyConstraint<U>
): InsertModifier<{ readonly update: U }> => {
  if (update === undefined) throw new TypeError("ON DUPLICATE KEY UPDATE requires assignments")
  return onConflict(undefined, { update })
}

/** MySQL-only mutation modifier for UPDATE IGNORE. */
export const ignore: ReturnType<typeof lock<"ignore">> = /* @__PURE__ */ lock("ignore")

/** MySQL-only mutation modifier for DELETE QUICK. */
export const quick: ReturnType<typeof lock<"quick">> = /* @__PURE__ */ lock("quick")

/** MySQL-only mutation modifier for LOW_PRIORITY mutations. */
export const lowPriority: ReturnType<typeof lock<"lowPriority">> = /* @__PURE__ */ lock("lowPriority")

/** MySQL-only mutation ordering and limiting. */
export { orderBy, limit } from "./internal/dsl.js"

/** MySQL-only multi-target mutation forms. */
export { update, delete_ as delete } from "./internal/dsl.js"
