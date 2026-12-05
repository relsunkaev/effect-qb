import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import { withTransaction as withSqlTransaction } from "../internal/executor.js"
import type { TransactionClause } from "../internal/query/ast.js"
import { normalizePostgresDriverError, type PostgresDriverError } from "./errors/index.js"

export type TransactionIsolationLevel = NonNullable<Extract<TransactionClause, { readonly kind: "transaction" }>["isolationLevel"]>

export interface TransactionOptions {
  readonly isolationLevel: TransactionIsolationLevel
}

export interface TransactionIsolationError {
  readonly _tag: "TransactionIsolationError"
  readonly reason: "invalid-isolation-level" | "nested-transaction"
  readonly isolationLevel: TransactionIsolationLevel
}

const isolationStatements = {
  "read committed": "SET TRANSACTION ISOLATION LEVEL READ COMMITTED",
  "repeatable read": "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
  serializable: "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"
} satisfies Record<TransactionIsolationLevel, string>

export function runPostgresTransaction<A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | PostgresDriverError, R | SqlClient.SqlClient>
export function runPostgresTransaction<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: TransactionOptions
): Effect.Effect<A, E | PostgresDriverError | TransactionIsolationError, R | SqlClient.SqlClient>
export function runPostgresTransaction<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options?: TransactionOptions
): Effect.Effect<A, E | PostgresDriverError | TransactionIsolationError, R | SqlClient.SqlClient> {
  return Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    if (options !== undefined) {
      const isolationLevel = options.isolationLevel
      if (!Object.hasOwn(isolationStatements, isolationLevel)) {
        return yield* Effect.fail({ _tag: "TransactionIsolationError", reason: "invalid-isolation-level", isolationLevel } as const)
      }
      if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
        return yield* Effect.fail({ _tag: "TransactionIsolationError", reason: "nested-transaction", isolationLevel } as const)
      }
    }

    let bodySucceeded = false
    return yield* sql.withTransaction(Effect.gen(function*() {
      if (options !== undefined) yield* sql.unsafe(isolationStatements[options.isolationLevel])
      const result = yield* effect
      bodySucceeded = true
      return result
    })).pipe(
      Effect.mapError((error): E | PostgresDriverError =>
        SqlError.isSqlError(error) ? normalizePostgresDriverError(error) : error as E),
      Effect.catchCause((cause) => {
        // Effect 4.0 reports a failed COMMIT as a defect. Never recover a defect from the body.
        const reason = cause.reasons.length === 1 ? cause.reasons[0] : undefined
        return bodySucceeded && reason && Cause.isDieReason(reason) && SqlError.isSqlError(reason.defect)
          ? Effect.fail(normalizePostgresDriverError(reason.defect))
          : Effect.failCause(cause)
      })
    )
  })
}

/** Runs a scoped PostgreSQL transaction. Isolation applies to the outer transaction only. */
export function withTransaction<A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | SqlError.SqlError, R | SqlClient.SqlClient>
export function withTransaction(options: TransactionOptions): <A, E, R>(
  effect: Effect.Effect<A, E, R>
) => Effect.Effect<A, E | PostgresDriverError | TransactionIsolationError, R | SqlClient.SqlClient>
export function withTransaction<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: TransactionOptions
): Effect.Effect<A, E | PostgresDriverError | TransactionIsolationError, R | SqlClient.SqlClient>
export function withTransaction<A, E, R>(
  effectOrOptions: Effect.Effect<A, E, R> | TransactionOptions,
  options?: TransactionOptions
): unknown {
  if (!Effect.isEffect(effectOrOptions)) {
    return <A, E, R>(effect: Effect.Effect<A, E, R>) => runPostgresTransaction(effect, effectOrOptions)
  }
  return options === undefined ? withSqlTransaction(effectOrOptions) : runPostgresTransaction(effectOrOptions, options)
}
