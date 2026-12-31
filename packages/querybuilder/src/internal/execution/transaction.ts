import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"

/**
 * Effect 4.0 can die with a failed COMMIT. A failed rollback or savepoint
 * release can also die, electing a typed body failure to a defect alongside
 * it. Record the original reasons per run so that body defects stay defects.
 */
export const normalizedTransaction = <D>(normalize: (error: SqlError.SqlError) => D) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<
    A, Exclude<E, SqlError.SqlError> | D, R | SqlClient.SqlClient
  > => Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    let body: readonly Cause.Reason<E>[] = []
    const transaction = sql.withTransaction(Effect.onError(self, (cause) =>
      Effect.sync(() => { body = cause.reasons })))

    // A caller interrupt must still run this classifier after the driver's
    // uninterruptible cleanup. Keep acquisition and the body interruptible.
    return yield* Effect.uninterruptibleMask((restore) => Effect.catchCause(restore(transaction), (cause) => {
      // Effect can de-duplicate reasons before combining them with cleanup.
      // Unchanged defects retain their identity. A promoted failure retains
      // its value and annotations, even if another reason has the same value.
      const failures = body.filter(Cause.isFailReason)
      const reasons = cause.reasons.map((reason): Cause.Reason<Exclude<E, SqlError.SqlError> | D> => {
        if (Cause.isInterruptReason(reason)) return reason
        if (Cause.isDieReason(reason)) {
          if (body.includes(reason)) return reason
          const defect = reason.defect
          const index = failures.findIndex((item) => Object.is(item.error, defect))
          if (index !== -1) {
            const original = failures.splice(index, 1)[0]!
            reason = Cause.makeFailReason(original.error).annotate(Cause.reasonAnnotations(reason))
          } else if (SqlError.isSqlError(defect)) {
            return Cause.makeFailReason(normalize(defect)).annotate(Cause.reasonAnnotations(reason))
          } else return reason
        }
        return SqlError.isSqlError(reason.error)
          ? Cause.makeFailReason(normalize(reason.error)).annotate(Cause.reasonAnnotations(reason))
          : reason as Cause.Fail<Exclude<E, SqlError.SqlError>>
      })
      return Effect.failCause(Cause.fromReasons(reasons))
    }))
  })

/**
 * Runs an effect within the ambient `effect/sql` transaction service.
 *
 * Nested calls rely on the underlying client transaction implementation for
 * savepoint behavior.
 */
export const withTransaction = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | SqlError.SqlError, R | SqlClient.SqlClient> =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => sql.withTransaction(effect))
  )
