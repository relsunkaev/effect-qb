import * as RowSet from "../row-set.js"
import * as Table from "../table-state.js"
import type * as QueryAst from "../query/ast.js"
import type { RenderState, SqlDialect } from "../dialect.js"
import * as Casing from "../casing.js"
import { flattenSelection } from "../projections.js"
import { expressionNode } from "../query/visitor.js"

// Table.Class exposes the same metadata on a constructor.
const isTable = (source: unknown): source is Table.AnyTable =>
  (typeof source === "function" || typeof source === "object" && source !== null) && Table.TypeId in source

export const casingForTable = (
  table: Table.AnyTable,
  state: RenderState
): Casing.Options | undefined =>
  Casing.merge(state.casing, table[Table.TypeId].casing)

const casedColumnName = (
  columnName: string,
  state: RenderState,
  tableName?: string
): string => {
  if (tableName !== undefined) {
    const source = state.sourceNames?.get(tableName)
    if (source) return source.columns.get(columnName) ?? columnName
  }
  return Casing.applyCategory(state.casing, "columns", columnName)
}

export const casedTableReferenceName = (
  tableName: string,
  state: RenderState
): string =>
  state.sourceNames?.get(tableName)?.tableName ?? Casing.applyCategory(state.casing, "tables", tableName)

export const quoteColumn = (
  columnName: string,
  state: RenderState,
  dialect: SqlDialect,
  tableName?: string
): string => dialect.quoteIdentifier(casedColumnName(columnName, state, tableName))

export const stateWithTableCasing = (
  state: RenderState,
  source: unknown
): RenderState =>
  isTable(source)
    ? { ...state, casing: casingForTable(source, state) }
    : state

const referenceCasing = (
  reference: { readonly casing?: Casing.Options },
  state: RenderState
): Casing.Options | undefined =>
  Casing.merge(state.casing, reference.casing)

export const renderReferenceTable = (
  reference: {
    readonly tableName: string
    readonly schemaName?: string
    readonly casing?: Casing.Options
  },
  state: RenderState,
  dialect: SqlDialect
): string => {
  const casing = referenceCasing(reference, state)
  const tableName = Casing.applyCategory(casing, "tables", reference.tableName)
  const schemaName = reference.schemaName === undefined
    ? undefined
    : Casing.applyCategory(casing, "schemas", reference.schemaName)
  return dialect.renderTableReference(tableName, tableName, schemaName)
}

export const quoteReferenceColumn = (
  columnName: string,
  reference: { readonly casing?: Casing.Options },
  state: RenderState,
  dialect: SqlDialect
): string =>
  dialect.quoteIdentifier(Casing.applyCategory(referenceCasing(reference, state), "columns", columnName))

// An empty mapping preserves the original names, even under a global casing override.
const unchangedColumns: ReadonlyMap<string, string> = new Map()

const registerSourceReference = (
  source: unknown,
  tableName: string,
  state: RenderState
): void => {
  if (isTable(source)) {
    const tableState = source[Table.TypeId]
    const casing = casingForTable(source, state)
    const renderedTableName = tableState.kind === "alias"
      ? tableName
      : Casing.applyCategory(casing, "tables", tableState.baseName)
    const columns = casing?.columns === undefined || casing.columns === "preserve"
      ? unchangedColumns
      : new Map(Object.keys(tableState.fields).map((name) => [name, Casing.apply(casing.columns, name)]))
    if (columns.size) Casing.assertEmitted("columns", columns.values())
    state.sourceNames?.set(tableName, {
      tableName: renderedTableName,
      physical: tableState,
      ...(tableState.kind as string === "view" ? {
        projected: new Set(flattenSelection(source[RowSet.TypeId].selection).map(({ expression }) => expressionNode(expression)))
      } : {}),
      columns
    })
    return
  }
  if (typeof source === "object" && source !== null && "columns" in source) {
    // Two subqueries can export the same alias, names and types. Only the
    // column references created by this binding identify its actual values.
    const fields = flattenSelection(source.columns as Record<string, unknown>)
    const projected = new Set(fields.map(({ expression }) => expressionNode(expression)))
    state.sourceNames?.set(tableName, { tableName, columns: unchangedColumns, projected })
  }
}

export const registerQuerySources = (
  ast: QueryAst.Ast<Record<string, unknown>, any, QueryAst.QueryStatement>,
  state: RenderState
): void => {
  if (ast.from !== undefined) {
    registerSourceReference(ast.from.source, ast.from.tableName, state)
  }
  for (const source of ast.fromSources ?? []) {
    registerSourceReference(source.source, source.tableName, state)
  }
  for (const join of ast.joins) {
    registerSourceReference(join.source, join.tableName, state)
  }
  if (ast.into !== undefined) {
    registerSourceReference(ast.into.source, ast.into.tableName, state)
  }
  if (ast.target !== undefined) {
    registerSourceReference(ast.target.source, ast.target.tableName, state)
  }
  for (const target of ast.targets ?? []) {
    registerSourceReference(target.source, target.tableName, state)
  }
  if (ast.using !== undefined) {
    registerSourceReference(ast.using.source, ast.using.tableName, state)
  }
  // Only local bindings share this SQL namespace. Aliases are already final.
  if (state.sourceNames && state.sourceNames.size > 1) {
    for (const [logical, source] of state.sourceNames) {
      if (logical !== source.tableName) {
        Casing.assertEmitted("tables", Array.from(state.sourceNames.values(), binding => binding.tableName))
        break
      }
    }
  }
}

/** Names used here are physical, after casing and before table aliases. */
export const renderPhysicalTable = (
  source: unknown,
  tableName: string,
  baseTableName: string,
  state: RenderState,
  dialect: SqlDialect
): string => {
  const table = isTable(source) ? source : undefined
  const metadata = table?.[Table.TypeId]
  const casing = table ? casingForTable(table, state) : state.casing
  const base = Casing.applyCategory(casing, "tables", metadata?.baseName ?? baseTableName)
  const alias = state.sourceNames?.get(tableName)?.tableName ??
    (metadata?.kind === "alias" ? tableName : metadata ? base : Casing.applyCategory(casing, "tables", tableName))
  const schema = metadata?.schemaName === undefined ? undefined
    : Casing.applyCategory(casing, "schemas", metadata.schemaName)
  if (!schema || schema === "public") state.unqualifiedTables?.add(base)
  return dialect.renderTableReference(alias, base, schema)
}
