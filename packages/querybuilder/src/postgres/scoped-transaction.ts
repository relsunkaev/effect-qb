import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"

import type { Policies, Project, ProjectExecutor } from "../standard/checked.js"
import { scopedTransaction, type Handle as Scoped, type Run } from "../internal/execution/scoped-transaction.js"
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

const runWith = <C extends Policies = {}>(project?: Project<C>) =>
  scopedTransaction<ProjectExecutor<C, Executor.QueryExecutor>, PostgresDriverError, Options, Executor.TransactionIsolationError>(({ readOnly, isolationLevel }) => ({
    executor: project ? project.executor(Executor.make()) : Executor.make(),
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
  }))

/** Run an outer transaction. The callback owns the connection until its effect completes. */
export const run: Run<Executor.QueryExecutor, PostgresDriverError, Options, Executor.TransactionIsolationError> = /*#__PURE__*/ runWith()

export interface ProjectTransaction<C extends Policies> extends
  Run<ProjectExecutor<C, Executor.QueryExecutor>, PostgresDriverError, Options, Executor.TransactionIsolationError> {}

/** Apply a project's policies to every handle and nested savepoint. */
export const forProject: <C extends Policies>(project: Project<C>) => ProjectTransaction<C> = runWith
