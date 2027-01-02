import * as Schema from "effect/Schema"

import {
  type AnyColumnDefinition,
  type BrandedValue,
  type IdentityOf,
  type HasDefault,
  type InsertType,
  type IsGenerated,
  type IsNullable,
  type SelectType,
  type UpdateType
} from "./column-state.js"

export type TableSchemaVariant = "select" | "insert" | "update"

/** Normalized field map used by table definitions. */
export type TableFieldMap = Record<string, AnyColumnDefinition>

type WriteMode<Column extends AnyColumnDefinition> =
  IsGenerated<Column> extends true ? "generated" :
  IsNullable<Column> extends true ? "optional" :
  HasDefault<Column> extends true ? "optional" : "required"

// Reuse the same field decision across tables with matching column definitions.
type WriteKey<K extends PropertyKey, Column extends AnyColumnDefinition, Mode extends "optional" | "generated"> =
  WriteMode<Column> extends Mode ? K : never

type WriteKeys<Fields extends TableFieldMap, Mode extends "optional" | "generated"> = {
  [K in keyof Fields]: WriteKey<K, Fields[K], Mode>
}[keyof Fields]

type RequiredInsertKeys<Fields extends TableFieldMap> =
  Exclude<keyof Fields, WriteKeys<Fields, "optional" | "generated">>

type UpdateKeys<Fields extends TableFieldMap, PrimaryKey extends keyof Fields> = Exclude<
  keyof Fields,
  WriteKeys<Fields, "generated"> | PrimaryKey
>

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** Row shape returned by selecting from a table. */
export type SelectRow<
  TableName extends string,
  Fields extends TableFieldMap,
  SchemaName extends string | undefined = "public",
  BaseName extends string = TableName
> = Simplify<{
  [K in keyof Fields]: BrandedValue<SelectType<Fields[K]>, IdentityOf<Fields[K], TableName, K & string, SchemaName, BaseName>>
}>

// An omitted field like toString exposes the inherited Object function.
// A string index checks only supplied fields, so it accepts that omission
// without admitting a supplied function in place of a SQL value.
type WriteRow<R, Optional> = [Optional & keyof Object] extends [never] ? R : R | (
  { [K in keyof R]: R[K] | (K extends Optional & keyof Object ? Object[K] : never) } &
  Readonly<Record<string, R[keyof R]>>
)

/** Insert payload derived from a table field map. */
export type InsertRow<
  TableName extends string,
  Fields extends TableFieldMap,
  SchemaName extends string | undefined = "public",
  BaseName extends string = TableName,
  Omitted extends undefined = never
> = [WriteKeys<Fields, "optional" | "generated">] extends [never]
  // A table with all fields required needs just one mapping.
  ? { -readonly [K in keyof Fields]-?: BrandedValue<InsertType<Fields[K]>, IdentityOf<Fields[K], TableName, K & string, SchemaName, BaseName>> }
  : WriteRow<Simplify<
    { [K in RequiredInsertKeys<Fields>]: BrandedValue<InsertType<Fields[K]>, IdentityOf<Fields[K], TableName, K & string, SchemaName, BaseName>> } &
    { [K in WriteKeys<Fields, "optional">]?: Omitted | BrandedValue<InsertType<Fields[K]>, IdentityOf<Fields[K], TableName, K & string, SchemaName, BaseName>> }
  >, WriteKeys<Fields, "optional">>

/** Update payload derived from a table field map and primary key. */
export type UpdateRow<
  TableName extends string,
  Fields extends TableFieldMap,
  PrimaryKey extends keyof Fields,
  SchemaName extends string | undefined = "public",
  BaseName extends string = TableName
> = WriteRow<{
  [K in UpdateKeys<Fields, PrimaryKey>]?: BrandedValue<UpdateType<Fields[K]>, IdentityOf<Fields[K], TableName, K & string, SchemaName, BaseName>>
}, UpdateKeys<Fields, PrimaryKey>>

const selectSchema = (
  column: AnyColumnDefinition
): Schema.Top =>
  column.metadata.nullable ? Schema.NullOr(column.schema) : column.schema

const insertSchema = (
  column: AnyColumnDefinition
): any | undefined => {
  if (column.metadata.generated) {
    return undefined
  }
  const base = column.metadata.nullable
    ? Schema.NullOr(column.schema)
    : column.schema
  return column.metadata.nullable || column.metadata.hasDefault ? Schema.optionalKey(base) : base
}

const updateSchema = (
  column: AnyColumnDefinition,
  isPrimaryKey: boolean
): any | undefined => {
  if (column.metadata.generated || isPrimaryKey) {
    return undefined
  }
  const base = column.metadata.nullable
    ? Schema.NullOr(column.schema)
    : column.schema
  return Schema.optionalKey(base)
}

type SchemaOfVariant<
  Variant extends TableSchemaVariant,
  TableName extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
> = Variant extends "select" ? Schema.ConstraintDecoder<SelectRow<TableName, Fields>, never>
  : Variant extends "insert" ? Schema.ConstraintDecoder<InsertRow<TableName, Fields>, never>
  : Schema.ConstraintDecoder<UpdateRow<TableName, Fields, PrimaryKeyColumns>, never>

const fieldSchemaForVariant = (
  variant: TableSchemaVariant,
  column: AnyColumnDefinition,
  columnName: string,
  primaryKeySet: ReadonlySet<string>
): any | undefined => {
  switch (variant) {
    case "select":
      return selectSchema(column)
    case "insert":
      return insertSchema(column)
    case "update":
      return updateSchema(column, primaryKeySet.has(columnName))
  }
}

export const deriveSchema = <
  Variant extends TableSchemaVariant,
  TableName extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  variant: Variant,
  tableName: TableName,
  fields: Fields,
  primaryKeyColumns: readonly PrimaryKeyColumns[]
): SchemaOfVariant<Variant, TableName, Fields, PrimaryKeyColumns> => {
  const primaryKeySet = new Set<string>(primaryKeyColumns)
  const structFields: Record<string, any> = {}
  for (const [key, column] of Object.entries(fields)) {
    const schema = fieldSchemaForVariant(variant, column, key, primaryKeySet)
    if (schema !== undefined) {
      structFields[key] = schema
    }
  }
  return Schema.Struct(structFields) as unknown as SchemaOfVariant<Variant, TableName, Fields, PrimaryKeyColumns>
}

export const deriveSelectSchema = <
  TableName extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  tableName: TableName,
  fields: Fields,
  primaryKeyColumns: readonly PrimaryKeyColumns[]
): Schema.ConstraintDecoder<SelectRow<TableName, Fields>, never> =>
  deriveSchema("select", tableName, fields, primaryKeyColumns)

export const deriveInsertSchema = <
  TableName extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  tableName: TableName,
  fields: Fields,
  primaryKeyColumns: readonly PrimaryKeyColumns[]
): Schema.ConstraintDecoder<InsertRow<TableName, Fields>, never> =>
  deriveSchema("insert", tableName, fields, primaryKeyColumns)

export const deriveUpdateSchema = <
  TableName extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  tableName: TableName,
  fields: Fields,
  primaryKeyColumns: readonly PrimaryKeyColumns[]
): Schema.ConstraintDecoder<UpdateRow<TableName, Fields, PrimaryKeyColumns>, never> =>
  deriveSchema("update", tableName, fields, primaryKeyColumns)

/**
 * Derives the `select`, `insert`, and `update` schemas for a table.
 *
 * This is the central place where the column capability flags are turned into
 * real runtime schemas.
 *
 * @deprecated Prefer `deriveSelectSchema`, `deriveInsertSchema`, and
 * `deriveUpdateSchema` so individual variants are derived lazily.
 */
export const deriveSchemas = <
  TableName extends string,
  Fields extends TableFieldMap,
  PrimaryKeyColumns extends keyof Fields & string
>(
  tableName: TableName,
  fields: Fields,
  primaryKeyColumns: readonly PrimaryKeyColumns[]
): {
  readonly select: Schema.ConstraintDecoder<SelectRow<TableName, Fields>, never>
  readonly insert: Schema.ConstraintDecoder<InsertRow<TableName, Fields>, never>
  readonly update: Schema.ConstraintDecoder<UpdateRow<TableName, Fields, PrimaryKeyColumns>, never>
} => ({
  select: deriveSelectSchema(tableName, fields, primaryKeyColumns),
  insert: deriveInsertSchema(tableName, fields, primaryKeyColumns),
  update: deriveUpdateSchema(tableName, fields, primaryKeyColumns)
})
