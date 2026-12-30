import { runScoped, type Handle as Scoped, type Run } from "../internal/execution/scoped-transaction.js"
import type { SqliteDriverError } from "./errors/index.js"
import * as Executor from "./executor.js"

export type { Active, TransactionScopeError } from "../internal/execution/scoped-transaction.js"

/** Pass a handle to dependent work without losing its transaction identity. */
export type Handle<Id, ReadOnly extends boolean = false, Names extends string = never> =
  Scoped<Executor.QueryExecutor, SqliteDriverError, ReadOnly, Names, Id>

/** Run an outer transaction. Read-only mode restricts the operations on its handle. */
export const run: Run<Executor.QueryExecutor, SqliteDriverError> = (body, options) =>
  runScoped({
    executor: Executor.make(),
    readOnly: options?.readOnly,
    isolationLevel: options?.isolationLevel,
    transact: Executor.withNormalizedTransaction
  }, body)
