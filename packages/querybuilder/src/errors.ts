/**
 * Semantic guards over normalized executor errors. Preserve the original
 * error, query and dialect metadata. None of these predicates chooses a retry
 * policy or guesses a failure from human-readable text.
 */
import { matches, type Known } from "./internal/error-match.js"
export { isConnectionFailure, type ConnectionFailure } from "./internal/error-connection.js"

const unique = [
  "23505",
  "ER_DUP_ENTRY", "ER_DUP_ENTRY_WITH_KEY_NAME", "ER_DUP_KEY", "ER_DUP_UNIQUE", "ER_DUP_UNKNOWN_IN_INDEX",
  "SQLITE_CONSTRAINT_UNIQUE", "SQLITE_CONSTRAINT_PRIMARYKEY", "SQLITE_CONSTRAINT_ROWID"
] as const

export type UniqueViolation = Known<typeof unique[number]>
/** A duplicate value violated a unique key, including primary keys. */
export const isUniqueViolation = <E>(error: E): error is E & UniqueViolation => matches(error, unique)

const foreignKey = [
  "23503",
  "ER_NO_REFERENCED_ROW", "ER_NO_REFERENCED_ROW_2", "ER_ROW_IS_REFERENCED", "ER_ROW_IS_REFERENCED_2",
  "SQLITE_CONSTRAINT_FOREIGNKEY"
] as const

export type ForeignKeyViolation = Known<typeof foreignKey[number]>
/** A referenced row was missing, or a dependent row prevented a change. */
export const isForeignKeyViolation = <E>(error: E): error is E & ForeignKeyViolation => matches(error, foreignKey)

const deadlock = ["40P01", "ER_LOCK_DEADLOCK"] as const
export type Deadlock = Known<typeof deadlock[number]>
/** A database reported a transaction deadlock. */
export const isDeadlock = <E>(error: E): error is E & Deadlock => matches(error, deadlock)

const serialization = ["40001"] as const
export type SerializationFailure = Known<typeof serialization[number]>
/** PostgreSQL reported a serialization failure. MySQL identifies its deadlock separately. */
export const isSerializationFailure = <E>(error: E): error is E & SerializationFailure => matches(error, serialization)

const contention = [
  "55P03", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_NOWAIT",
  "SQLITE_BUSY", "SQLITE_BUSY_RECOVERY", "SQLITE_BUSY_SNAPSHOT", "SQLITE_BUSY_TIMEOUT",
  "SQLITE_LOCKED", "SQLITE_LOCKED_SHAREDCACHE", "SQLITE_LOCKED_VTAB"
] as const

export type LockContention = Known<typeof contention[number]>
/** Lock acquisition failed or timed out, or SQLite reported a busy database. */
export const isLockContention = <E>(error: E): error is E & LockContention => matches(error, contention)

export type TransactionConflict = SerializationFailure | Deadlock | LockContention
/** Includes serialization failures, transaction deadlocks and lock contention. */
export const isTransactionConflict = <E>(error: E): error is E & TransactionConflict =>
  isSerializationFailure(error) || isDeadlock(error) || isLockContention(error)
