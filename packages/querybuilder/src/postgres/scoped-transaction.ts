import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"

import { runScoped, type Handle as Scoped, type Run } from "../internal/execution/scoped-transaction.js"
import type { PostgresDriverError } from "./errors/index.js"
import * as Executor from "./executor.js"

export { requireScopeForLocks, type Active, type TransactionScopeError } from "../internal/execution/scoped-transaction.js"

export interface Options {
  readonly readOnly?: boolean
  readonly isolationLevel?: Executor.TransactionIsolationLevel
}

/** Pass a handle to dependent work without losing its transaction identity. */
export type Handle<Id, ReadOnly extends boolean = false, Names extends string = never> =
  Scoped<Executor.QueryExecutor, PostgresDriverError, ReadOnly, Names, Id>

/** Run an outer transaction. The callback owns the connection until its effect completes. */
export const run: Run<Executor.QueryExecutor, PostgresDriverError, Options, Executor.TransactionIsolationError> =
  (body, options) => {
    const { readOnly, isolationLevel } = options ?? {}
    return runScoped({
      executor: Executor.make(),
      readOnly,
      insertMany: Executor.insertMany,
      nested: Executor.withNormalizedTransaction,
      transact: work => {
        const effect = readOnly ? Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          yield* sql.unsafe("SET TRANSACTION READ ONLY")
          return yield* work
        }) : work
        return isolationLevel === undefined
          ? Executor.withNormalizedTransaction(effect)
          : Executor.withNormalizedTransaction(effect, { isolationLevel })
      }
    }, body)
  }
