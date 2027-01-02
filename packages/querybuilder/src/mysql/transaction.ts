import type { Policies, Project, ProjectExecutor } from "../standard/checked.js"
import { scopedTransaction, type Handle as Scoped, type Run } from "../internal/execution/scoped-transaction.js"
import type { MysqlDriverError } from "./errors/index.js"
import * as Executor from "./executor.js"

export { requireScopeForLocks, type Active, type TransactionScopeError } from "../internal/execution/scoped-transaction.js"

/** Pass a handle to dependent work without losing its transaction identity. */
export type Handle<Id, ReadOnly extends boolean = false, Names extends string = never> =
  Scoped<Executor.QueryExecutor, MysqlDriverError, ReadOnly, Names, Id>

const runWith = <C extends Policies = {}>(project?: Project<C>) =>
  scopedTransaction<ProjectExecutor<C, Executor.QueryExecutor>, MysqlDriverError>(options => ({
    executor: project ? project.executor(Executor.make()) : Executor.make(),
    readOnly: options.readOnly,
    isolationLevel: options.isolationLevel,
    transact: Executor.withNormalizedTransaction
  }))

/** Run an outer transaction. Read-only mode restricts the operations on its handle. */
export const run: Run<Executor.QueryExecutor, MysqlDriverError> = /*#__PURE__*/ runWith()

export interface ProjectTransaction<C extends Policies> extends
  Run<ProjectExecutor<C, Executor.QueryExecutor>, MysqlDriverError> {}

/** Apply a project's policies to every handle and nested savepoint. */
export const forProject: <C extends Policies>(project: Project<C>) => ProjectTransaction<C> = runWith
