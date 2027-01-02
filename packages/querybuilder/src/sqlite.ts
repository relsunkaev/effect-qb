/** SQLite-specific column extensions. Portable columns are exported from `effect-qb`. */
export * as Column from "./sqlite/column-extension.js"
/** SQLite datatype witnesses and coercion families. */
export * as Datatypes from "./sqlite/datatypes/index.js"
/** SQLite error catalog and error normalization helpers. */
export * as Errors from "./sqlite/errors/index.js"
export type { SqliteReadQueryError, SqliteErrorFields, SqliteQueryContext, SqliteErrorLike, KnownSqliteError } from "./sqlite/errors/index.js"
/** SQLite-specific SQL function expressions. */
export * as Function from "./sqlite/function/index.js"
/** SQLite-specific JSON expression helpers. Portable JSON helpers are exported from the root package. */
export * as Json from "./sqlite/json.js"
/** SQLite-specialized typed query execution contracts. */
export * as Executor from "./sqlite/executor.js"
/** Connection-bound transactions with named savepoints. */
export * as Transaction from "./sqlite/transaction.js"
export type { TransactionScopeError } from "./sqlite/transaction.js"
/** SQLite-only query extensions. For portable builders, import { Query } from "effect-qb". */
export * as Query from "./sqlite/query-extension.js"
/** SQLite-only database-type constructors for casts and typed references. */
export { type as Type } from "./sqlite/type.js"
/** SQLite-specialized built-in renderer entrypoint. */
export * as Renderer from "./sqlite/renderer.js"
/** Compile reusable SQL and bind per-invocation parameters. */
export * as Compiler from "./sqlite/compiler.js"
