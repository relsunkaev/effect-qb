import { closeTables } from "../internal/closed-schema.js"
import type { MatchingConflictArbiter } from "../internal/query/dsl-source-types.js"
import type { TableFieldMap } from "../internal/schema-derivation.js"
import type { AnyBoundColumn, BoundColumnTypeId } from "../internal/column-state.js"
import * as BaseTable from "../internal/table.js"

type Dialect = string

type DialectColumn = import("../internal/column-state.js").AnyColumnDefinition

type DialectFieldMap = Record<string, DialectColumn>

type InlinePrimaryKeyKeys<Fields extends DialectFieldMap> = Extract<{
  [K in keyof Fields]: Fields[K]["metadata"]["primaryKey"] extends true ? K : never
}[keyof Fields], string>

export type TableDefinition<
  Name extends string,
  Fields extends DialectFieldMap,
  PrimaryKeyColumns extends keyof Fields & string = InlinePrimaryKeyKeys<Fields>,
  Kind extends "schema" | "alias" = "schema",
  SchemaName extends string | undefined = "public",
  ConflictArbiters extends BaseTable.ConflictArbiter = BaseTable.TableDefinition<
    Name,
    Fields,
    PrimaryKeyColumns,
    Kind,
    SchemaName
  >[typeof BaseTable.TypeId]["conflictArbiters"][number],
  CheckDialects extends string = string,
  BaseName extends string = Name
> = BaseTable.TableDefinition<Name, Fields, PrimaryKeyColumns, Kind, SchemaName, ConflictArbiters, CheckDialects, BaseName>

export type TableClassStatic<
  Name extends string,
  Fields extends DialectFieldMap,
  PrimaryKeyColumns extends keyof Fields & string = InlinePrimaryKeyKeys<Fields>,
  SchemaName extends string = "public",
  ConflictArbiters extends BaseTable.ConflictArbiter = BaseTable.TableClassStatic<
    Name,
    Fields,
    PrimaryKeyColumns,
    SchemaName
  >[typeof BaseTable.TypeId]["conflictArbiters"][number]
> = BaseTable.TableClassStatic<Name, Fields, PrimaryKeyColumns, SchemaName, ConflictArbiters>

export type AnyTable = BaseTable.AnyTable<Dialect>

type FieldsOfTable<Table extends BaseTable.AnyTable> = Table[typeof BaseTable.TypeId]["fields"] extends infer Fields extends DialectFieldMap
  ? Fields
  : never

type PrimaryKeyOfTable<Table extends BaseTable.AnyTable> = Table[typeof BaseTable.TypeId]["primaryKey"][number]

type SchemaNameOfTable<Table extends BaseTable.AnyTable> =
  Table[typeof BaseTable.TypeId]["schemaName"] extends infer SchemaName extends string ? SchemaName : "public"

type ConflictArbiterOfTable<Table extends BaseTable.AnyTable> = Table[typeof BaseTable.TypeId]["conflictArbiters"][number]

export type TableOption = BaseTable.TableOption

export const TypeId: typeof BaseTable.TypeId = BaseTable.TypeId
export const OptionsSymbol: typeof BaseTable.OptionsSymbol = BaseTable.OptionsSymbol
export const options: typeof BaseTable.options = BaseTable.options
export const option = BaseTable.option

export const make = BaseTable.make

export function alias<Table extends AnyTable, AliasName extends string>(
  table: Table, aliasName: BaseTable.LiteralStringInput<AliasName>
): BaseTable.CarryCasing<Table, TableDefinition<
  AliasName,
  FieldsOfTable<Table>,
  PrimaryKeyOfTable<Table>,
  "alias",
  SchemaNameOfTable<Table>,
  ConflictArbiterOfTable<Table>,
  string,
  Table[typeof BaseTable.TypeId]["baseName"]
>>
export function alias<AliasName extends string>(table: AnyTable, aliasName: BaseTable.LiteralStringInput<AliasName>): unknown {
  return BaseTable.alias(table as any, aliasName)
}

type ClassApi = {
  <Self = never>(
    name: "",
    schemaName?: string | undefined
  ): never
  <Self = never>(
    name: string,
    schemaName: ""
  ): never
  <Self = never, const SchemaName extends string = "public", const Name extends string = string>(
    name: BaseTable.NonEmptyStringInput<Name>,
    ...schema: [SchemaName] extends ["public"]
      ? [schemaName?: BaseTable.NonEmptySchemaNameInput<SchemaName>]
      : [schemaName: BaseTable.NonEmptySchemaNameInput<SchemaName>]
  ): <
    Fields extends DialectFieldMap
  >(fields: Fields & BaseTable.NonEmptyFieldMap<Fields, Name, SchemaName>) => [Self] extends [never]
    ? BaseTable.MissingSelfGeneric
    : TableClassStatic<Name, Fields, InlinePrimaryKeyKeys<Fields>, SchemaName>
}

export const Class: ClassApi = ((name: string, schemaName = "public") =>
  BaseTable.Class(name as never, schemaName)) as ClassApi

export { orderedFields, type OrderedFields } from "../internal/ddl-validation.js"

export const primaryKey = BaseTable.primaryKey
export const unique = BaseTable.unique
export const index = BaseTable.index
export const foreignKey = BaseTable.foreignKey

export const check = BaseTable.check

export const selectSchema = BaseTable.selectSchema
export const insertSchema = BaseTable.insertSchema
export const updateSchema = BaseTable.updateSchema

export type SelectOf<Table extends BaseTable.RowSource> = BaseTable.SelectOf<Table>
export type InsertOf<Table extends BaseTable.RowSource> = BaseTable.InsertOf<Table>
export type UpdateOf<Table extends BaseTable.RowSource> = BaseTable.UpdateOf<Table>

type Tables<DB> = Readonly<Record<keyof DB, BaseTable.AnyTable>>
type State<T extends BaseTable.AnyTable> = T[typeof BaseTable.TypeId]

type InlineTarget<R, Local extends string> = R extends { readonly target: () => infer C extends AnyBoundColumn }
  ? C extends AnyBoundColumn
    ? readonly [
        C[typeof BoundColumnTypeId]["schemaName"], C[typeof BoundColumnTypeId]["baseTableName"],
        readonly [C[typeof BoundColumnTypeId]["columnName"]], readonly [Local]
      ]
    : never
  : never

type Targets<T extends BaseTable.AnyTable, Fields extends TableFieldMap = State<T>["fields"]> = {
  [K in keyof Fields & string]: InlineTarget<Fields[K]["metadata"]["references"], K>
}[keyof Fields & string] | BaseTable.ForeignKeyTargetsOf<T>
  | (T extends { readonly [BaseTable.options]: infer Options extends BaseTable.DeclaredTableOptions }
      ? BaseTable.ForeignKeyTargetOf<Options[number]["option"]> : never)

type Reference = readonly [schema: unknown, name: string, columns: readonly string[], local: readonly string[]]
type SchemaName<S> = [NonNullable<S>] extends [never] ? "public" : NonNullable<S>

type Eligible<T extends BaseTable.AnyTable, Source extends BaseTable.AnyTable, Ref extends Reference> =
  T extends unknown
    ? Ref[1] extends State<T>["baseName"]
      ? SchemaName<Ref[0]> extends SchemaName<State<T>["schemaName"]>
        ? string extends keyof State<T>["fields"] ? true
          : true extends MatchingConflictArbiter<BaseTable.AnyTable, T, Ref[2], false>
            ? string extends Ref[3][number] ? true : BaseTable.CompatibleForeignKey<State<Source>["fields"], Ref[3], T, Ref[2]>
            : false
        : false
      : false
    : never

// Index by table name once. Looking through every table for every reference
// makes the type cost quadratic in the number of declarations.
type Owners<DB extends Tables<DB>> = {
  [K in keyof DB as State<DB[K]>["baseName"]]: K
}
type HasKey<DB extends Tables<DB>, K, Source extends BaseTable.AnyTable, Ref extends Reference> =
  K extends keyof DB ? [Eligible<DB[K], Source, Ref>] extends [true] ? true : false : never

// Dynamic names and selectors are resolved once every table has been declared.
type MissingKey<
  DB extends Tables<DB>,
  Source extends BaseTable.AnyTable,
  Target = Targets<Source>,
  Index extends Record<string, unknown> = Owners<DB>
> =
  Target extends Reference
    ? string extends Target[0] | Target[1] | Target[2][number] ? never
      : true extends HasKey<DB, Index[Target[1]], Source, Target> ? never : Target
    : never

type CheckTable<DB extends Tables<DB>, T extends BaseTable.AnyTable, Missing = T extends unknown ? MissingKey<DB, T> : never> =
  [Extract<T, { readonly [BaseTable.TypeId]: { readonly kind: "alias" } }>] extends [never]
    ? [Missing] extends [never] ? unknown : {
        readonly __effect_qb_error__: "A foreign key requires a complete, type-compatible immediate key in the closed schema"
        readonly __effect_qb_target__: Missing
      }
    : never

/**
 * Validate all lazy foreign keys against this complete set of tables.
 * The returned tables retain the validated targets. Input declarations stay lazy.
 */
export const closedSchema: <const DB extends Tables<DB>>(
  tables: DB & NoInfer<{ [K in keyof DB]: CheckTable<DB, DB[K]> }>
) => DB = closeTables
