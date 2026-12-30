import type * as RowSet from "../row-set.js"
import type * as Expression from "../scalar.js"
import type * as Table from "../table.js"
import type * as Query from "./plan.js"
import type { SupportedDialect } from "./requirements.js"

// Mirrors tableName in analysis.ts. Reports name the original table, never
// its local alias, a derived binding, or the SQL casing used by a renderer.
type Qualified<Name extends string, Schema> =
  string extends Schema ? string : Schema extends "public" | undefined ? Name
    : Schema extends string ? `${Schema}.${Name}` : string

type TableName<Binding> =
  Binding extends { readonly baseName: infer Base extends string; readonly schemaName: infer Schema }
    ? Qualified<Base, Schema> : never

type Bindings<Available extends Record<string, RowSet.AnySource>> =
  NonNullable<Available[keyof Available]["_boundTable"]>

type TargetBinding<Target> = Target extends { readonly [Table.TypeId]: infer Binding } ? Binding : never
type TargetName<Target> = Target extends { readonly targetName: infer Name } ? Name
  : TargetBinding<Target> extends { readonly name: infer Name } ? Name : never

type LocalAccess<P extends Query.Plan.Any,
  Statement = Query.StatementOfPlan<P>,
  Sources = Bindings<Query.AvailableOfPlan<P>>,
  Target = Query.MutationTargetOfPlan<P>
> = {
  readonly inspectedUnqualified: import("./cte-types.js").Unqualified<Sources>
  readonly inspectedReads: Statement extends "select" ? TableName<Sources>
    : Statement extends "merge" | "update" | "delete"
      ? TableName<Exclude<Sources, { readonly name: TargetName<Target> }>> : never
  readonly inspectedWrites: Statement extends "insert" | "update" | "delete" | "merge"
    ? TableName<Extract<Sources, { readonly name: TargetName<Target> }>>
    : Statement extends "truncate" | "createTable" | "createIndex" | "dropTable" | "dropIndex" | "alterTable"
      ? TableName<TargetBinding<Target>> : never
}

// Only carry the local scope across a boundary. Earlier scopes already have
// one marker each. Retaining the plan itself would retain its entire AST.
export type NestedAccess<P extends Query.Plan.Any> = P extends unknown ? LocalAccess<P> : never

type Access<P extends Query.Plan.Any> = NestedAccess<P> |
  Extract<Query.PlanRequirements<P>, { readonly inspectedReads: string; readonly inspectedWrites: string }>

export type ReadTables<P extends Query.Plan.Any> = Access<P>["inspectedReads"]
export type WrittenTables<P extends Query.Plan.Any> = Access<P>["inspectedWrites"]

type Extension<Db> = Db extends { readonly extension: infer Name extends string } ? { readonly extension: Name }
  : "extension" extends keyof Db ? { readonly extension: string } : never

// SQL type descriptors can nest and can be recursive. Beyond five layers
// only the runtime visitor can safely name all required extensions.
type TypeExtensions<Db, Depth extends readonly unknown[] = []> =
  0 extends (1 & Db) ? { readonly extension: string }
  : Depth["length"] extends 5 ? { readonly extension: string }
  : Extension<Db>
    | (Db extends { readonly element: infer Inner } | { readonly base: infer Inner } | { readonly subtype: infer Inner }
      ? TypeExtensions<Inner, [...Depth, unknown]>
      : Db extends { readonly fields: infer Fields } ? TypeExtensions<Fields[keyof Fields], [...Depth, unknown]> : never)

type Descriptor<Value> = Value extends { readonly [Expression.TypeId]: { readonly dbType: infer Db } } ? Db : never

export type ExpressionExtensions<Value> =
  Value extends { readonly [Expression.TypeId]: { readonly dialect: "standard" | "mysql" | "sqlite" } }
    ? never : TypeExtensions<Descriptor<Value>>

type InsertKeys<Source> = Source extends Query.Plan.Any ? keyof Query.SelectionOfPlan<Source>
  : Source extends { readonly selection: infer Fields } | { readonly columns: infer Fields } ? keyof Fields : never

// INSERT FROM also reads the corresponding target descriptors for implicit
// casts (especially UNNEST). Omitted columns don't add their requirements.
export type InsertExtensions<P extends Query.Plan.Any, Source> =
  Query.MutationTargetOfPlan<P> extends { readonly columns: infer Columns }
    ? TypeExtensions<Descriptor<Columns[Extract<InsertKeys<Source>, keyof Columns>]>> : never

type ColumnRequirements<Column> =
  | (Column extends { readonly __effect_qb_ddl_requirements__?: infer R } ? Extract<R, { readonly extension: string }> : never)
  | (Column extends { readonly metadata: { readonly checks: readonly (infer Check)[] } } ? Extension<Check> : never)

type DdlExtensions<P extends Query.Plan.Any, Target = Query.MutationTargetOfPlan<P>> =
  Query.StatementOfPlan<P> extends "createTable"
    ? Target extends { readonly columns: infer Columns; readonly [Table.TypeId]: { readonly fields: infer Fields } }
      ? TypeExtensions<Descriptor<Columns[keyof Columns]>> | ColumnRequirements<Fields[keyof Fields]>
      : never
    : never

type ExtensionRequirements<P extends Query.Plan.Any> =
  Extract<Query.PlanRequirements<P>, { readonly extension: string }> | DdlExtensions<P>

export type Extensions<P extends Query.Plan.Any> = ExtensionRequirements<P>["extension"]

// Exclude unknown names before flattening the union. A dynamic descriptor
// must not obscure a different expression's known requirement.
type LiteralName<R> = R extends { readonly extension: infer Name extends string }
  ? string extends Name ? never : Name : never
export type KnownExtensions<P extends Query.Plan.Any> = LiteralName<ExtensionRequirements<P>>

export type Dialects<P extends Query.Plan.Any> = P extends unknown
  ? string extends Query.PlanDialectOf<P> ? SupportedDialect : Query.DialectsOf<P> : never
