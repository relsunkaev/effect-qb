import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import type { Connection } from "effect/sql/SqlConnection"
import * as Stream from "effect/Stream"
import type { RenderedQuery } from "../renderer.js"

// Lazy pulls may open a cursor in the sink's transaction. In that case the
// sink must be able to release it before the transaction commits.
export const CursorScope = /*#__PURE__*/ Context.Reference<Scope.Scope | undefined>(
  "effect-qb/PostgresCursorScope", { defaultValue: () => undefined }
)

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
    const source = yield* Effect.scope
    const cursor = sink ? yield* Scope.fork(sink) : undefined
    if (cursor) yield* Scope.addFinalizerExit(source, exit => Scope.close(cursor, exit))
    const close = run(`close "${name}"`)
    // A failed sink may already have rolled back the savepoint that opened
    // this cursor. Closing a missing cursor would abort the caller's transaction.
    const closeIfOpen = Effect.flatMap(run("select 1 from pg_catalog.pg_cursors where name = $1", [name]),
      rows => rows.length > 0 ? Effect.asVoid(close) : Effect.void)
    yield* Scope.provide(Effect.acquireRelease(
      run(`declare "${name}" no scroll cursor for ${query.sql}`, query.params),
      (_, exit) => Exit.isSuccess(exit) ? Effect.orDie(close) : Effect.ignore(closeIfOpen),
      { interruptible: true }
    ), cursor ?? source)

    const size = 512
    const fetch = run(`fetch forward ${size} from "${name}"`)
    return Stream.paginate(undefined, () => Effect.map(fetch, rows =>
      [rows, rows.length === size ? Option.some(undefined) : Option.none()] as const))
  }))
