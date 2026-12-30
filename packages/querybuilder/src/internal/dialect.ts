import type * as Schema from "effect/Schema"

import type * as QueryAst from "./query/ast.js"
import type { Projection } from "./projections.js"
import type * as Expression from "./scalar.js"
import type * as Casing from "./casing.js"
import type * as Table from "./table.js"

/**
 * Mutable rendering state shared while serializing SQL for a concrete dialect.
 *
 * Slots in `params` are allocated during traversal. Final SQL order determines
 * driver bindings. A nested statement can share slots without sharing scope.
 */
export interface RenderState {
  readonly params: unknown[]
  readonly placeholder?: "$" | "?"
  readonly valueMappings?: Expression.DriverValueMappings
  readonly casing?: Casing.Options
  readonly projection?: "client" | "server"
  readonly root?: RenderState
  readonly groupedSql?: Map<string, string | undefined>
  readonly unqualifiedTables?: Set<string>
  readonly ctes: {
    readonly name: string
    readonly sql: string
    readonly recursive?: boolean
  }[]
  readonly cteSources: Map<string, { readonly plan: unknown, readonly emit: () => void }>
  readonly sourceNames?: Map<string, {
    readonly tableName: string
    readonly shadowed?: boolean
    readonly projected?: ReadonlySet<object>
    readonly columns: ReadonlyMap<string, string>
    readonly physical?: Casing.State & { readonly baseName: string; readonly schemaName: string | undefined; readonly fields: object }
  }>
  readonly rowLocalColumns?: boolean
  readonly excludedTarget?: Table.AnyTable
}

export interface RenderValueContext {
  readonly dbType?: Expression.DbType.Any
  readonly runtimeSchema?: Schema.Top
  readonly driverValueMapping?: Expression.DriverValueMapping
}

export const sqlText = (value: string): string => {
  if (typeof value === "string" && value.includes("\0")) throw new Error("SQL text cannot contain NUL")
  return value
}

export const quoteDoubleQuotedIdentifier = (value: string): string => {
  sqlText(value)
  return `"${value.includes('"') ? value.replaceAll("\"", "\"\"") : value}"`
}

export const quoteBacktickIdentifier = (value: string): string => {
  sqlText(value)
  return `\`${value.includes('`') ? value.replaceAll("`", "``") : value}\``
}

export const renderDbTypeName = sqlText

export interface RenderedAst {
  readonly sql: string
  readonly projections: readonly Projection[]
}

/** Runtime contract for dialect-owned SQL lowering and shared traversal. */
export interface SqlDialect<Name extends string = string> {
  readonly name: Name
  quoteIdentifier(value: string): string
  renderLiteral(value: unknown, state: RenderState, context?: RenderValueContext): string
  renderTableReference(tableName: string, baseTableName: string, schemaName?: string): string
  renderSourceReference(
    source: unknown,
    tableName: string,
    baseTableName: string,
    state: RenderState,
    dialect: SqlDialect<Name>
  ): string
  renderConcat(values: readonly string[]): string
  renderQueryAst(
    ast: QueryAst.Ast<Record<string, unknown>, any, QueryAst.QueryStatement>,
    state: RenderState,
    dialect: SqlDialect<Name>
  ): RenderedAst
  renderExpression(
    expression: Expression.Any,
    state: RenderState,
    dialect: SqlDialect<Name>,
    target?: "client"
  ): string
}
