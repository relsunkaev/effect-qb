import type { PostgresSqlStateCode } from "./catalog.js"
import type { KnownPostgresErrorByCode, PostgresDriverError } from "./normalize.js"
import type { PostgresErrorLike } from "./types.js"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

export const sqlStatePattern = /^[0-9A-Z]{5}$/

/** Runtime guard for objects that look like Postgres driver errors. */
export const isPostgresErrorLike = (value: unknown): value is PostgresErrorLike =>
  isRecord(value) &&
  (
    (typeof value.code === "string" && sqlStatePattern.test(value.code)) ||
    typeof value.severity === "string" ||
    typeof value.message === "string" ||
    typeof value.messagePrimary === "string"
  )

/** Type guard for a specific SQLSTATE code. Raw errors narrow to their code. */
export function hasSqlState<Code extends PostgresSqlStateCode>(
  error: PostgresDriverError,
  code: Code
): error is KnownPostgresErrorByCode<Code>
export function hasSqlState<Code extends PostgresSqlStateCode>(
  error: unknown,
  code: Code
): error is { readonly code: Code }
export function hasSqlState(error: unknown, code: PostgresSqlStateCode): boolean {
  return isRecord(error) && error.code === code
}
