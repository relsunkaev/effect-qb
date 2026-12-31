import type { DdlClause, TransactionClause } from "./ast.js"
import { makeRuntimePlan } from "./plan.js"
import * as Plan from "../row-set.js"
import * as Table from "../table-state.js"

type DslTransactionDdlRuntimeContext = {
  readonly profile: {
    readonly dialect: string
  }
  readonly targetSourceDetails: (target: any) => { readonly sourceName: string; readonly sourceBaseName: string }
  readonly normalizeColumnList: (columns: string | readonly string[]) => readonly string[]
  readonly defaultIndexName: (tableName: string, columns: readonly string[], unique: boolean) => string
}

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

export const makeDslTransactionDdlRuntime = (ctx: DslTransactionDdlRuntimeContext) => {
  const control = (transaction: TransactionClause) => makeRuntimePlan({
    selection: {}, required: [], available: {}, dialect: ctx.profile.dialect
  }, {
    kind: transaction.kind, select: {}, transaction
  }, { capabilities: "transaction", statement: transaction.kind })

  const definition = (target: any, ddl: DdlClause, details = ctx.targetSourceDetails(target)) => {
    const { sourceName, sourceBaseName } = details
    return makeRuntimePlan({
      selection: {}, required: [], available: {},
      dialect: ddl.kind === "createTable" ? Table.createTableDialect(target) : target[Plan.TypeId].dialect
    }, {
      kind: ddl.kind, select: {}, ddl,
      target: { kind: "from", tableName: sourceName, baseTableName: sourceBaseName, source: target }
    }, { capabilities: "ddl", statement: ddl.kind })
  }

  return {
    transaction: (options: { readonly isolationLevel?: any; readonly readOnly?: boolean } = {}) =>
      control({ kind: "transaction", isolationLevel: options.isolationLevel, readOnly: options.readOnly }),
    commit: () => control({ kind: "commit" }),
    rollback: () => control({ kind: "rollback" }),
    savepoint: (name: string) => control({ kind: "savepoint", name }),
    rollbackTo: (name: string) => control({ kind: "rollbackTo", name }),
    releaseSavepoint: (name: string) => control({ kind: "releaseSavepoint", name }),
    createTable: (target: any, options: { readonly ifNotExists?: boolean } = {}) =>
      definition(target, { kind: "createTable", ifNotExists: normalizeStatementFlag(options.ifNotExists) }),
    dropTable: (target: any, options: { readonly ifExists?: boolean } = {}) =>
      definition(target, { kind: "dropTable", ifExists: normalizeStatementFlag(options.ifExists) }),
    createIndex: (target: any, columns: string | readonly string[], options: {
      readonly name?: string; readonly unique?: boolean; readonly ifNotExists?: boolean
    } = {}) => {
      const normalized = ctx.normalizeColumnList(columns)
      const unique = normalizeStatementFlag(options.unique)
      const ifNotExists = normalizeStatementFlag(options.ifNotExists)
      const name = options.name
      const details = ctx.targetSourceDetails(target)
      return definition(target, {
        kind: "createIndex", name: name ?? ctx.defaultIndexName(details.sourceBaseName, normalized, unique),
        columns: normalized as readonly [string, ...string[]], unique, ifNotExists
      }, details)
    },
    dropIndex: (target: any, columns: string | readonly string[], options: {
      readonly name?: string; readonly ifExists?: boolean
    } = {}) => {
      const normalized = ctx.normalizeColumnList(columns)
      const ifExists = normalizeStatementFlag(options.ifExists)
      const name = options.name
      const details = ctx.targetSourceDetails(target)
      return definition(target, {
        kind: "dropIndex", name: name ?? ctx.defaultIndexName(details.sourceBaseName, normalized, false), ifExists
      }, details)
    }
  }
}
