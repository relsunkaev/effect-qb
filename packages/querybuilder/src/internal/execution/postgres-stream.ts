import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Latch from "effect/Latch"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import * as SqlClient from "effect/sql/SqlClient"
import type { Connection } from "effect/sql/SqlConnection"
import { isSqlError, SqlError, UnknownError } from "effect/sql/SqlError"
import * as Stream from "effect/Stream"
import type { RenderedQuery } from "../renderer.js"
import { isDriverError, unwrapDriverCause } from "./driver-error.js"

// Lazy pulls may open a cursor in the sink's transaction. In that case the
// sink must be able to release it before the transaction commits.
export const CursorScope = /*#__PURE__*/ Context.Reference<Scope.Scope | undefined>(
  "effect-qb/PostgresCursorScope", { defaultValue: () => undefined }
)

// A producer can fail on a prefetched page after Stream.take has returned.
// A finalizer has no typed error channel. Report that failure to just the
// enclosing transaction before it tries to commit or release a savepoint.
interface CursorState {
  readonly parent: CursorState | undefined
  readonly transaction: SqlClient.TransactionConnection.Service | undefined
  readonly reads: Set<Read>
  readonly writes: Set<Fiber.Fiber<unknown, unknown>>
  failure?: { readonly connection: Connection, readonly error: SqlError }
}
const CurrentCursors = /*#__PURE__*/ Context.Reference<CursorState | undefined>(
  "effect-qb/PostgresCursorFailure", { defaultValue: () => undefined }
)
const within = <T extends { readonly parent: T | undefined }>(state: T | undefined, parent: T | undefined) => {
  for (let current = state; current; current = current.parent) {
    if (current === parent) return true
  }
  return false
}
const transactionAborted = (error: unknown) => {
  const driver = isSqlError(error) ? unwrapDriverCause(error) : isDriverError(error) ? error : undefined
  return typeof driver === "object" && driver !== null && "code" in driver && driver.code === "25P02"
}

// Stream.run forwards upstream errors directly in Effect 4.0 and hides
// them inside Die(Done(cause)) in later versions until the sink exits.
// Replace only a lone driver 25P02, never application errors or defects.
export const failedPullCursor = (cause: Cause.Cause<unknown>) => {
  let reason = cause.reasons.length === 1 ? cause.reasons[0] : undefined
  if (reason && Cause.isDieReason(reason) && Cause.isDone(reason.defect) && Cause.isCause(reason.defect.value)) {
    const inner = reason.defect.value.reasons
    reason = inner.length === 1 ? inner[0] : undefined
  }
  return reason && Cause.isFailReason(reason) && transactionAborted(reason.error)
    ? Effect.map(CurrentCursors, state => state?.failure?.error)
    : Effect.succeed(undefined)
}

export const checkCursorFailures = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const state: CursorState = {
    parent: yield* CurrentCursors,
    transaction: Option.getOrUndefined(yield* Effect.serviceOption(sql.transactionService)),
    reads: new Set(), writes: new Set()
  }
  const result = yield* Effect.provideService(body, CurrentCursors, state).pipe(
    // A subsequent statement can only report that PostgreSQL already aborted
    // the transaction. Preserve application failures, even with the same code.
    Effect.mapError(error => state.failure && transactionAborted(error) ? state.failure.error : error)
  )
  if (state.failure) return yield* Effect.fail(state.failure.error)
  return result
})

// Buffered and merged producers may run before the sink starts, in their
// own scopes. A blocked FETCH must release the wire before ROLLBACK can run.
type Read = Fiber.Fiber<unknown, SqlError>
const pageSize = 512

// Merged producers can begin outside the sink's fiber and survive multiple
// batches. Start pages only during pulls, so a FETCH cannot slip between
// checking the outstanding reads and an INSERT or a savepoint change.
interface BatchGate {
  sink: Fiber.Fiber<unknown, unknown>
  readonly latch: Latch.Latch
  readonly stream: Scope.Scope
  readonly scope: Scope.Scope
  readonly caller: Context.Context<never>
  readonly scopedProducer: boolean
  owner?: CursorState | undefined
  context?: Context.Context<never> | undefined
  children: number
  closed?: boolean
}
const gates = /*#__PURE__*/ new WeakMap<Connection, BatchGate[]>()
interface ProducerRun { gate?: BatchGate }
const Producer = /*#__PURE__*/ Context.Reference<ProducerRun | undefined>(
  "effect-qb/PostgresStreamProducer", { defaultValue: () => undefined }
)

// Acquire the parent's savepoint before starting the child stream. Otherwise
// a child can fork a worker that waits on its own parent's paused pull.
export const withProducerScope = <A, E, R, D>(run: Effect.Effect<A, E, R>, failure: (cause: Error) => D) =>
  Effect.flatMap(Producer, outer => {
    const child = Effect.provideService(run, Producer, {})
    return outer?.gate ? inProducerTransaction(child, failure) : child
  })

// Child pulls (e.g. concurrent flatMap) inherit their producer's context.
const registerProducer = (gate: BatchGate, fiber: Fiber.Fiber<unknown, unknown>) => {
  if (fiber.getRef(Producer)?.gate !== gate) fiber.setContext(Context.add(fiber.context, Producer, { gate }))
}

// The sink receives the stream's scope after buffer and merge have forked.
// Track its scoped producers as well as the cursor reader, since a second
// buffer can run a tap in a different fiber from the database read.
const trackProducers = (gate: BatchGate, scope: Scope.Scope) => {
  const state = scope.state
  if (state._tag !== "Open") return
  for (const key of state.finalizers?.keys() ?? [state.finalizerKey]) {
    if (Fiber.isFiber(key)) registerProducer(gate, key)
    else if (key && typeof key === "object" && "parent" in key && key.parent === scope) {
      trackProducers(gate, key as Scope.Scope)
    }
  }
}

// A buffer or merge forks its producer before the sink enters the
// savepoint. A transaction started in that producer must nest under the
// current pull, not queue behind the sink that is waiting for its input.
export const inProducerTransaction = <A, E, R, D>(
  body: Effect.Effect<A, E, R>, failure: (cause: Error) => D,
  statementSavepoint?: Effect.Effect<A, E, R>
) => Effect.withFiber<A, E | D, R>(fiber => {
  const current = fiber.getRef(CurrentCursors)
  const registered = fiber.getRef(Producer)
  const sql = Option.getOrUndefined(Context.getOption(fiber.context, SqlClient.SqlClient))
  const service = sql?.transactionService
  const transaction = service && Option.getOrUndefined(Context.getOption(fiber.context, service))
  const connection = transaction?.[0]
  const active = connection && gates.get(connection)
  if (!registered && !active?.length) return body
  return Effect.gen(function*() {
    let gate = registered?.gate
    if ((!registered || registered.gate && registered.gate.sink !== fiber) &&
        active?.some(item => item !== gate && item.sink !== fiber && (current === item.owner || !within(current, item.owner)))) {
      // Concurrent map workers may start before the channel registers them
      // in its scope. Let registration finish before looking up ownership.
      yield* Effect.yieldNow
      for (const item of active) trackProducers(item, item.stream)
      gate = fiber.getRef(Producer)?.gate
    }
    // A producer can itself open a transaction. Its children inherit the
    // producer marker, but an independent sink in that transaction still
    // owns a separate savepoint. Check the transaction before running any
    // statement that is not borrowing a producer's current pull.
    if (!gate || gate.sink === fiber || gate.closed ||
        (current !== gate.owner && within(current, gate.owner))) {
      if (service && active) {
        const siblings = active.filter(item => item !== gate && item.sink !== fiber &&
          Option.getOrUndefined(Context.getOption(item.caller, service)) === transaction)
        // A bare source may start a detached timeout or parallel child
        // before it can be identified. Waiting there can deadlock the pull.
        if (!active.some(item => item.sink === fiber) &&
            siblings.some(item => !item.scopedProducer && item.stream.state._tag === "Open")) {
          return yield* Effect.fail(failure(new Error(
            "Cannot identify the upstream transaction. Use Pg.Bulk.insertStream for concurrent producers."
          )))
        }
        // The sink could otherwise roll back a sibling's successful write.
        if (siblings.length && statementSavepoint) return yield* statementSavepoint
      }
      return yield* body
    }
    // A connection can only support one child savepoint at a time. Wait
    // outside it so queued producers cannot pin a completed batch. Give
    // downstream a chance to consume the previous result before borrowing.
    while (!gate.closed) {
      const prior = gate.owner?.writes.values().next().value
      if (!gate.latch.isOpen()) yield* gate.latch.await
      else if (prior) {
        yield* Fiber.await(prior)
        yield* Effect.yieldNow
      } else break
      gate = fiber.getRef(Producer)?.gate ?? gate
    }
    if (!gate.context || !gate.owner || gate.closed) return yield* Effect.interrupt
    // Forward just the services installed by the savepoint. Keep the
    // producer's own dependencies intact.
    const changes = new Map([...gate.context.mapUnsafe].filter(
      ([key, value]) => gate.caller.mapUnsafe.get(key) !== value
    ))
    // This write already borrowed its parent's savepoint. Further nested
    // batches must not wait for the next pull from that same parent.
    changes.set(Producer.key, {})
    // A buffered tap can start on the next row while the previous row
    // finishes a batch. Keep its savepoint alive until the tap settles.
    const writes = gate.owner.writes
    const write = yield* Effect.forkChild(Effect.provideContext(statementSavepoint ?? body, Context.makeUnsafe(changes)), { startImmediately: true })
    writes.add(write)
    write.addObserver(() => writes.delete(write))
    return yield* Fiber.join(write)
  })
})

// A concurrent worker can retain the first pull's savepoint across batches.
// Give it a fresh child of the active savepoint so Stream.take can cancel
// its statement without aborting the retained batch.
export const inProducerStatement = <A, R>(body: Effect.Effect<A, SqlError, R>) =>
  inProducerTransaction(
    body,
    cause => new SqlError({ reason: new UnknownError({ cause, message: cause.message }) }),
    Effect.flatMap(SqlClient.SqlClient, sql => sql.withTransaction(body))
  )

export const gateBatchPulls = <A extends readonly unknown[] | void, E, R>(
  connection: Connection, stream: Scope.Scope, scope: Scope.Scope, pull: Effect.Effect<A, E, R>
) => Effect.gen(function*() {
  // Publish this scope before waiting for a parent's savepoint. A producer
  // already started by Stream.run must see its own sink while it waits.
  const caller = yield* Effect.context()
  const active = gates.get(connection) ?? []
  const sink = yield* Effect.withFiberSucceed(fiber => fiber)
  const run = yield* Producer
  const gate: BatchGate = {
    latch: Latch.makeUnsafe(), stream, scope, caller, sink, children: 0,
    scopedProducer: !!run && !run.gate
  }
  if (run && !run.gate) run.gate = gate
  let parent: BatchGate | undefined
  active.push(gate)
  gates.set(connection, active)
  trackProducers(gate, stream)
  yield* Scope.addFinalizer(scope, Effect.sync(() => {
    active.splice(active.indexOf(gate), 1)
    if (!active.length) gates.delete(connection)
    gate.closed = true
    gate.latch.openUnsafe()
    if (parent && --parent.children === 0 && parent.owner) parent.latch.openUnsafe()
  }))
  // Only an actual child pauses the active sink. A sibling waiting for
  // the driver's transaction permit must leave its producers free to run.
  const enter = Effect.withFiberSucceed(fiber => {
    gate.sink = fiber
    const current = fiber.getRef(CurrentCursors)
    parent = active.findLast(item => within(current, item.owner))
    if (parent) {
      parent.children++
      parent.latch.closeUnsafe()
    }
  })
  // Stream.unwrap can start workers here, after the stream scope was inspected.
  const upstream = Effect.provideService(pull, Producer, { gate })
  const ready: Exit.Exit<A, E>[] = []
  let waiting: Fiber.Fiber<A, E> | undefined
  const next = Effect.gen(function*() {
    const chunk = ready.shift()
    if (chunk) return yield* chunk
    const input = waiting ? Fiber.join(waiting) : upstream
    waiting = undefined
    const owner = yield* CurrentCursors
    const context = yield* Effect.context()
    return yield* Effect.acquireUseRelease(Effect.sync(() => {
      gate.owner = owner
      gate.context = context
      if (!gate.children) gate.latch.openUnsafe()
    }), () => input, () => Effect.sync(() => {
      gate.owner = undefined
      gate.context = undefined
      gate.latch.closeUnsafe()
    }))
  })
  // A concurrent producer may already be inside the savepoint when take
  // drops it. Stream.run normally interrupts it after the sink exits, but
  // the sink must finish rolling it back before writing the last batch.
  const settle = (done: boolean) => Effect.gen(function*() {
    const pending = (yield* CurrentCursors)?.writes.values().next().value
    if (!pending) return
    if (done) return yield* Fiber.interrupt(pending)
    // At a full batch boundary the end marker may be behind already
    // produced chunks. Leave the gate closed so no other transaction can
    // start. Bound the lookahead to one page plus the crossing chunk. If
    // the write finishes first the next batch resumes the same pull.
    let rows = 0
    while (rows <= pageSize && !pending.pollUnsafe()) {
      waiting = yield* Effect.forkIn(Effect.provideContext(pull, Context.add(caller, Producer, { gate })), scope)
      yield* Effect.raceFirst(Fiber.await(waiting), Fiber.await(pending))
      const result = waiting.pollUnsafe()
      if (!result) return
      ready.push(result)
      waiting = undefined
      if (Exit.isFailure(result) || result.value === undefined) return yield* Fiber.interrupt(pending)
      rows += result.value.length
    }
  })
  return { enter, pull: next, settle }
})

export const interruptFetches = /*#__PURE__*/ Effect.flatMap(CurrentCursors, current =>
  current ? Fiber.interruptAll([...current.reads, ...current.writes]) : Effect.void)
// Writes already have to wait for the wire. Surface a failed prefetch before
// a follow-up INSERT masks its cause with "transaction is aborted" (25P02).
export const awaitFetches = /*#__PURE__*/ Effect.gen(function*() {
  // A buffered producer may have closed in the caller's scope while a sink
  // savepoint was active. Let the sink handle that failure and roll back.
  const current = yield* CurrentCursors
  const connection = current?.transaction?.[0]
  for (let owner = current; owner && connection; owner = owner.parent) {
    if (owner.failure?.connection === connection) {
      const { error } = owner.failure
      if (owner !== current) delete owner.failure
      return yield* Effect.fail(error)
    }
  }
  if (current) {
    for (const read of [...current.reads]) yield* Fiber.join(read)
    // The producer owns the result of the nested operation and can catch it.
    for (const write of [...current.writes]) yield* Fiber.await(write)
  }
})

// A native stream owns the wire until its scope closes. FETCH lets concurrent
// readers and writes use the same transaction between bounded pages, even if
// an upstream fiber starts reading before a sink runs.
export const postgresTransactionStream = (connection: Connection, query: RenderedQuery<unknown>) =>
  Stream.unwrap(Effect.gen(function*() {
    const name = `effect_qb_${crypto.randomUUID()}`
    const run = (sql: string, params: readonly unknown[] = []) =>
      connection.executeUnprepared(sql, params, undefined)

    // Close as soon as either the source or sink ends, including Stream.take
    // and rollback. A failed statement may have already aborted the transaction.
    const sink = yield* CursorScope
    const sql = yield* SqlClient.SqlClient
    const transaction = Option.getOrUndefined(yield* Effect.serviceOption(sql.transactionService))
    const enclosing = yield* CurrentCursors
    // A raw SqlClient savepoint inherits the wrapper's context, but its
    // rollback is independent of the enclosing transaction.
    const origin = enclosing?.transaction === transaction ? enclosing : undefined
    let state = origin
    let producer: BatchGate | undefined
    let batchScope: Scope.Scope | undefined
    const report = (error: SqlError) => {
      if (state && !transactionAborted(error)) state.failure ??= { connection, error }
    }
    const source = yield* Effect.scope
    const cursor = sink ? yield* Scope.fork(sink) : undefined
    if (cursor) yield* Scope.addFinalizerExit(source, exit => Scope.close(cursor, exit))
    const close = run(`close "${name}"`)
    // A failed sink may already have rolled back the savepoint that opened
    // this cursor. Closing a missing cursor would abort the caller's transaction.
    const closeIfOpen = Effect.flatMap(run("select 1 from pg_catalog.pg_cursors where name = $1", [name]),
      rows => rows.length > 0 ? Effect.asVoid(close) : Effect.void)
    let failed = false
    let active: Read | undefined
    let closing = false
    // DECLARE can fail during planning, before a single row is fetched.
    // Track both operations for cancellation and preserve the first failure.
    const read = (command: ReturnType<typeof run>) => Effect.gen(function*() {
      // A cursor stays with the sink that started it across pages and
      // batches, including while a nested sink borrows the connection.
      const gate = producer ?? gates.get(connection)?.findLast(item => within(source, item.stream))
      while (gate && !gate.latch.isOpen()) yield* gate.latch.await
      if (closing) return []
      if (gate) {
        if (gate.closed) return yield* Effect.interrupt
        const caller = yield* Effect.withFiberSucceed(fiber => fiber)
        if (!within(caller.getRef(CurrentCursors), gate.owner)) registerProducer(gate, caller)
        producer = gate
        // A transaction started inside the pull owns its own rollback.
        // Only external producers need to adopt the sink's savepoint.
        const nested = origin !== gate.owner && within(origin, gate.owner)
        state = nested ? origin : gate.owner
        batchScope = nested ? undefined : gate.scope
      }
      const fiber = yield* Effect.forkChild(command, { startImmediately: true })
      active = fiber
      const reads = state?.reads
      reads?.add(fiber)
      fiber.addObserver(exit => {
        failed = Exit.isFailure(exit)
        if (failed) {
          // A merged producer can close with interruption as soon as another
          // branch fails. Capture the server error before that cleanup races it.
          const cause = Exit.findErrorOption(exit)
          if (Option.isSome(cause)) report(cause.value)
        } else active = undefined
        reads?.delete(fiber)
      })
      return yield* Fiber.join(fiber)
    })
    yield* Scope.provide(Effect.acquireRelease(
      read(run(`declare "${name}" no scroll cursor for ${query.sql}`, query.params)),
      (_, exit) => {
        // A cursor from a previous batch survives the current rollback. The
        // reader can finish successfully while CLOSE queues behind a failing
        // INSERT. Retry after the sink rolls back that savepoint.
        const cleanup = Effect.ignore(closeIfOpen)
        const afterRollback = () => batchScope ? Scope.addFinalizer(batchScope, cleanup) : cleanup
        if (Exit.isFailure(exit) || failed) return afterRollback()
        return Effect.catch(close, error => transactionAborted(error)
          ? afterRollback()
          : state ? Effect.sync(() => report(error)) : Effect.die(error))
      },
      { interruptible: true }
    ), cursor ?? source)

    // Interrupting a successful take's prefetched page would abort the whole
    // transaction. Let it finish, but keep the wait itself interruptible.
    yield* Scope.addFinalizerExit(cursor ?? source, exit => {
      closing = true
      const fiber = active
      if (!fiber) return Effect.void
      state?.reads.delete(fiber)
      if (Exit.isFailure(exit)) return Fiber.interrupt(fiber)
      return Effect.interruptible(Fiber.join(fiber)).pipe(
        Effect.onInterrupt(() => Fiber.interrupt(fiber)),
        Effect.catch(error => state ? Effect.sync(() => report(error)) : Effect.die(error))
      )
    })
    const fetch = read(run(`fetch forward ${pageSize} from "${name}"`))
    return Stream.paginate(undefined, () => Effect.map(fetch, rows =>
      [rows, rows.length === pageSize ? Option.some(undefined) : Option.none()] as const))
  }))

/** Only the Postgres and dialect-agnostic clients need the cursor transport. */
export const postgresTransport = { statement: inProducerStatement, stream: postgresTransactionStream }
