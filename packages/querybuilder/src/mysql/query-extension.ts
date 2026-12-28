/**
 * MySQL-only query extensions.
 * Portable builders: import { Query } from "effect-qb".
 * Source: ../standard/query.ts
 */
import { lock } from "./internal/query.js"

/** MySQL-only mutation modifier for UPDATE IGNORE. */
export const ignore: ReturnType<typeof lock<"ignore">> = lock("ignore")

/** MySQL-only mutation modifier for DELETE QUICK. */
export const quick: ReturnType<typeof lock<"quick">> = lock("quick")

/** MySQL-only mutation modifier for LOW_PRIORITY mutations. */
export const lowPriority: ReturnType<typeof lock<"lowPriority">> = lock("lowPriority")

/** MySQL-only mutation ordering and limiting. */
export { orderBy, limit } from "./internal/query.js"

/** MySQL-only multi-target mutation forms. */
export { update, delete } from "./internal/query.js"
