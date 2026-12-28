import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"

// Measure narrowing in application code without materializing the full catalogs.
declare const cause: unknown
const pg = Pg.Errors.normalizePostgresDriverError(cause)
if (Pg.Errors.hasSqlState(pg, "23505")) {
  const conflict: "@postgres/integrity-constraint-violation/unique-violation" = pg._tag
  const constraint: string | undefined = pg.constraintName
  // @ts-expect-error a unique violation cannot also be a serialization failure
  const retry: "40001" = pg.code
}
const my = My.Errors.normalizeMysqlDriverError(cause)
if (My.Errors.hasSymbol(my, "ER_DUP_ENTRY")) {
  const conflict: "@mysql/server/dup-entry" = my._tag
  // @ts-expect-error a duplicate key error cannot be a deadlock
  const retry: "ER_LOCK_DEADLOCK" = my.symbol
}
