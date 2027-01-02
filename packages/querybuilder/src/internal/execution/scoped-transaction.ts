import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Option from "effect/Option"
import type * as Scope from "effect/Scope"
import * as SqlClient from "effect/sql/SqlClient"
import type { SqlError } from "effect/sql/SqlError"

import type { InsertMany } from "../../postgres/bulk-insert.js"
import type { LiteralStringInput } from "../table-options.js"
import type { IsUnion } from "../query/dsl-source-types.js"
import type { Configurable, TransactionOperations, WithoutLocks } from "./contract.js"
import { addPolicy, readOnly, withPolicy } from "./options.js"

export interface TransactionScopeError {
  readonly _tag: "TransactionScopeError"
  readonly reason: "wrong-dialect" | "inactive" | "nested-transaction" | "invalid-savepoint" | "invalid-options"
}

const fail = (reason: TransactionScopeError["reason"]) =>
  Effect.fail({ _tag: "TransactionScopeError", reason } satisfies TransactionScopeError)

/** Apply to an ordinary executor to reserve locking statements for active transaction handles. */
export const requireScopeForLocks = <E extends Configurable>(executor: E): WithoutLocks<E> =>
  addPolicy(query => !query.capabilities.includes("locking"), "requireScopeForLocks")(executor) as WithoutLocks<E>

// Each callback introduces a fresh invariant parameter. An operation may use
// ordinary application services, but cannot bring its own SQL client or a
// cursor, prepared statement or query borrowed from another transaction.
declare const Session: unique symbol
declare const Access: unique symbol
export interface Active<Id> {
  readonly [Session]: (id: Id) => Id
}
type Services<R, Id> = Active<Id> | (R & Exclude<R, Active<any> | SqlClient.SqlClient>)
type Outside<R> = Exclude<R, Active<any> | Scope.Scope | SqlClient.SqlClient>

type Client = Configurable & { readonly dialect: string }
type Insert<E extends Client, Id, ReadOnly extends boolean> =
  true extends ReadOnly ? {} : E["dialect"] extends "postgres"
    ? { readonly insertMany: InsertMany<TransactionScopeError, Active<Id>> }
    : {}

class Rollback<Name extends string> {
  private readonly _tag = "Rollback"
  requested = false
  constructor(readonly name: Name) {}
}

type Body<E extends Client, DriverError, ReadOnly extends boolean, Names extends string, A, F, R> =
  <Id>(tx: Handle<E, DriverError, ReadOnly, Names, Id>) => Effect.Effect<A, F, Services<R, Id>>

export type Handle<E extends Client, DriverError, ReadOnly extends boolean, Names extends string, Id> =
  TransactionOperations<E, Active<Id>, true extends ReadOnly ? true : false> & Insert<E, Id, ReadOnly> & {
    // Generic method parameters are bivariant. Do not let a helper silently
    // change either the access mode or the set of active names.
    readonly [Access]: (state: [ReadOnly, Names]) => [ReadOnly, Names]
    /**
     * Success releases this savepoint and returns Some. An explicit rollback
     * returns None at its named boundary. Failure and interruption propagate.
     * Names are local to the callback. The SQL driver owns the physical names.
     */
    savepoint<const Name extends string, A, F, R>(
      name: LiteralStringInput<Name> & (true extends IsUnion<Name> ? never : Name extends Names ? never : Name),
      body: Body<E, DriverError, ReadOnly, Names | Name, A, F, R>
    ): Effect.Effect<Option.Option<A>, Exclude<F, SqlError | Rollback<Name>> | DriverError | TransactionScopeError,
      Active<Id> | Outside<R>>
    /** Unwind through the named savepoint, discarding all writes since it opened. */
    rollbackTo<Name extends Names>(name: Name): Effect.Effect<never, (Name extends Names ? Rollback<Name> : never) | TransactionScopeError, Active<Id>>
  }

interface Options {
  readonly readOnly?: boolean
  readonly isolationLevel?: never
}

type OptionValue<O, Key extends PropertyKey> = O extends unknown ? O[Key & keyof O] : never
type Outcome<A, F, R, D> = Effect.Effect<A, Exclude<F, SqlError> | D | TransactionScopeError, SqlClient.SqlClient | Outside<R>>

export type Run<E extends Client, DriverError, Settings extends { readonly readOnly?: boolean } = Options, SetupError = never> =
  <A, F, R, const O extends Partial<Settings> = {}>(
    body: Body<E, DriverError, true extends OptionValue<O, "readOnly"> ? true : false, never, A, F, R>,
    options?: O
  ) => Outcome<A, F, R, DriverError | (OptionValue<O, "isolationLevel"> extends undefined ? never : SetupError)>

interface Runtime extends Configurable {
  readonly streaming: import("./outcome.js").Streaming
  readonly dialect: string
  readonly execute: unknown
  readonly executeResult: unknown
  readonly prepare: unknown
  readonly stream: unknown
}

type RuntimeHandle = Omit<Runtime, keyof Configurable> & {
  readonly savepoint: (name: string, next: Callback) => Effect.Effect<unknown, unknown, unknown>
  readonly rollbackTo: (name: string) => Effect.Effect<never, unknown, unknown>
  readonly insertMany?: InsertMany<TransactionScopeError>
}
type Callback = (tx: RuntimeHandle) => Effect.Effect<unknown, unknown, unknown>
type Transaction = (body: Effect.Effect<unknown, unknown, unknown>) => Effect.Effect<unknown, unknown, unknown>

interface Setup {
  readonly executor: Runtime
  readonly transact: Transaction
  readonly nested?: Transaction
  readonly readOnly?: boolean
  readonly isolationLevel?: unknown
  readonly insertMany?: InsertMany
}

// Replace the ambient SQL client with a fresh scope for every callback.
// Each subscription checks service identity and transaction level.
export function scopedTransaction<E extends Client, D, Settings extends { readonly readOnly?: boolean } = Options, SetupError = never>(
  configure: (options: Partial<Settings>) => Setup & { readonly executor: { readonly dialect: E["dialect"] } }
): Run<E, D, Settings, SetupError>
export function scopedTransaction(configure: (options: Options) => Setup): unknown {
  return (body: unknown, options: Options = {}) => runScoped(configure(options), body)
}

function runScoped(setup: Setup, body: unknown) {
  return Effect.gen(function*() {
    const { executor, transact, nested = transact } = setup
    const sql = yield* SqlClient.SqlClient
    const dialect = sql.onDialectOrElse({
      pg: () => "postgres", mysql: () => "mysql", sqlite: () => "sqlite", orElse: () => undefined
    })
    if (dialect !== executor.dialect) return yield* fail("wrong-dialect")
    if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) return yield* fail("nested-transaction")
    if ((setup.readOnly !== undefined && typeof setup.readOnly !== "boolean") ||
        (setup.isolationLevel !== undefined && dialect !== "postgres")) return yield* fail("invalid-options")
    const base = setup.readOnly ? readOnly(executor) : executor

    const enter = (callback: Callback, points: ReadonlyMap<string, Rollback<string>>): Effect.Effect<unknown, unknown, unknown> =>
      Effect.gen(function*() {
        const current = yield* Effect.serviceOption(sql.transactionService)
        if (Option.isNone(current)) return yield* fail("inactive")
        let open = true
        let child = false
        const active = () => {
          const context = Fiber.getCurrent()?.context
          return open && !child && !!context && Context.getOrUndefined(context, SqlClient.SqlClient) === sql &&
            Context.getOrUndefined(context, sql.transactionService) === current.value
        }
        const db = withPolicy(
          query => active() && !query.opaque && !query.capabilities.includes("transaction") &&
            (dialect !== "mysql" || (!query.capabilities.includes("ddl") && query.statement !== "truncate")),
          "activeTransaction"
        )(base)

        // Named savepoints and PostgreSQL batch writes both borrow this
        // connection. A concurrent parent write could otherwise be rolled back
        // by the child. Reserve the level before opening its savepoint.
        const exclusive = <A, F, R>(effect: Effect.Effect<A, F, R>) => Effect.acquireUseRelease(
          Effect.suspend(() => {
            if (!active()) return fail("inactive")
            child = true
            return Effect.void
          }),
          () => effect,
          () => Effect.sync(() => { child = false })
        )

        const savepoint = (name: string, next: Callback) => Effect.suspend(() => {
          if (!name || typeof name !== "string" || points.has(name)) return fail("invalid-savepoint")
          const point = new Rollback(name)
          const nestedBody = enter(next, new Map(points).set(name, point)).pipe(
            // A generic error handler inside the callback must not accidentally
            // turn an explicit rollback into a commit.
            Effect.flatMap(value => point.requested ? Effect.fail(point) : Effect.succeed(value))
          )
          return exclusive(nested(nestedBody).pipe(
            Effect.map(Option.some),
            Effect.catchCause(cause => {
              // SQL rollback or a finalizer can fail at the same time. Drop
              // only this control signal, preserving all other reasons.
              const remaining = cause.reasons.filter(reason =>
                Cause.isInterruptReason(reason) || (Cause.isFailReason(reason) ? reason.error : reason.defect) !== point)
              if (remaining.length === cause.reasons.length) return Effect.failCause(cause)
              return remaining.length === 0
                ? Effect.succeed(Option.none())
                : Effect.failCause(Cause.fromReasons(remaining))
            })
          ))
        })

        const rollbackTo = (name: string) => Effect.gen(function*() {
          if (!active()) return yield* fail("inactive")
          const point = points.get(name)
          if (!point) return yield* fail("invalid-savepoint")
          point.requested = true
          return yield* Effect.fail(point)
        })

        const insert = setup.insertMany
        const insertMany: InsertMany<TransactionScopeError> | undefined = insert && !setup.readOnly
          ? (table, rows, options) => exclusive(Effect.suspend(() => insert(table, rows, options)))
          : undefined
        const { execute, executeResult, prepare, stream } = db
        const streaming = dialect === "postgres" && typeof current.value[0].executeUnprepared === "function"
          ? "transaction-cursor" : dialect === "mysql" && sql.driver === "mysql2" ? "incremental" : db.streaming
        return yield* Effect.suspend(() => callback({
          dialect, execute, executeResult, prepare, stream, streaming, savepoint, rollbackTo,
          ...(insertMany ? { insertMany } : {})
        })).pipe(Effect.scoped, Effect.ensuring(Effect.sync(() => { open = false })))
      })
    return yield* transact(enter(body as Callback, new Map()))
  })
}
