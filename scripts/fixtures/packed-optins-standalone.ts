// Test the standalone module without relying on root imports in this file.
import { eq, like } from "effect-qb/query"

export const same = eq
export const matches = like
