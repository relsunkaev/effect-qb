import type { DdlClause, TransactionClause } from "./ast.js"
import { makeRuntimePlan } from "./plan.js"
import * as Plan from "../row-set.js"
import * as Table from "../table-state.js"
import { normalizeColumnList } from "../table-options.js"
import { targetSourceDetails } from "./source-details.js"

const defaultIndexName = (
  tableName: string,
  columns: readonly string[],
  unique: boolean
): string => `${tableName}_${columns.join("_")}_${unique ? "uniq" : "idx"}`

export const renderTransactionIsolationLevel = (
  isolationLevel: unknown
): string => {
  if (isolationLevel === undefined) {
    return ""
  }
  return `isolation level ${isolationLevel as string}`
}

export const expectDdlClauseKind = <
  Ddl extends { readonly kind: string },
  Kind extends Ddl["kind"]
>(
  ddl: Ddl | undefined,
  _kind: Kind
): Extract<Ddl, { readonly kind: Kind }> =>
  ddl as Extract<Ddl, { readonly kind: Kind }>

export const expectTruncateClause = <
  Truncate extends { readonly kind: string }
>(
  truncate: Truncate | undefined
): Extract<Truncate, { readonly kind: "truncate" }> =>
  truncate as Extract<Truncate, { readonly kind: "truncate" }>

export const normalizeStatementFlag = (value: unknown): boolean =>
  (value as boolean | undefined) ?? false

export const normalizeStatementIdentifier = (
  _apiName: string,
  _identifierName: string,
  value: unknown
): string =>
  value as string

const control = (transaction: TransactionClause) => makeRuntimePlan({
  selection: {}, required: [], available: {}, dialect: "standard"
}, {
  kind: transaction.kind, select: {}, transaction
}, { capabilities: "transaction", statement: transaction.kind })

const definition = (target: any, ddl: DdlClause, details = targetSourceDetails(target)) => {
  const { sourceName, sourceBaseName } = details
  return makeRuntimePlan({
    selection: {}, required: [], available: {},
    dialect: ddl.kind === "createTable" ? Table.createTableDialect(target) : target[Plan.TypeId].dialect
  }, {
    kind: ddl.kind, select: {}, ddl,
    target: { kind: "from", tableName: sourceName, baseTableName: sourceBaseName, source: target }
  }, { capabilities: "ddl", statement: ddl.kind })
}

export const transaction = (options: { readonly isolationLevel?: any; readonly readOnly?: boolean } = {}) =>
  control({ kind: "transaction", isolationLevel: options.isolationLevel, readOnly: options.readOnly })

export const commit = () => control({ kind: "commit" })

export const rollback = () => control({ kind: "rollback" })

export const savepoint = (name: string) => control({ kind: "savepoint", name })

export const rollbackTo = (name: string) => control({ kind: "rollbackTo", name })

export const releaseSavepoint = (name: string) => control({ kind: "releaseSavepoint", name })

export const createTable = (target: any, options: { readonly ifNotExists?: boolean } = {}) =>
  definition(target, { kind: "createTable", ifNotExists: normalizeStatementFlag(options.ifNotExists) })

export const dropTable = (target: any, options: { readonly ifExists?: boolean } = {}) =>
  definition(target, { kind: "dropTable", ifExists: normalizeStatementFlag(options.ifExists) })

export const createIndex = (target: any, columns: string | readonly string[], options: {
  readonly name?: string; readonly unique?: boolean; readonly ifNotExists?: boolean
} = {}) => {
  const normalized = normalizeColumnList(columns)
  const unique = normalizeStatementFlag(options.unique)
  const ifNotExists = normalizeStatementFlag(options.ifNotExists)
  const name = options.name
  const details = targetSourceDetails(target)
  return definition(target, {
    kind: "createIndex", name: name ?? defaultIndexName(details.sourceBaseName, normalized, unique),
    columns: normalized as readonly [string, ...string[]], unique, ifNotExists
  }, details)
}

export const dropIndex = (target: any, columns: string | readonly string[], options: {
  readonly name?: string; readonly ifExists?: boolean
} = {}) => {
  const normalized = normalizeColumnList(columns)
  const ifExists = normalizeStatementFlag(options.ifExists)
  const name = options.name
  const details = targetSourceDetails(target)
  return definition(target, {
    kind: "dropIndex", name: name ?? defaultIndexName(details.sourceBaseName, normalized, false), ifExists
  }, details)
}
