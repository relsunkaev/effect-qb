import { pipeArguments, type Pipeable } from "effect/Pipeable"

import { ColumnTypeId } from "../internal/column-state.js"
import type { AnyColumnDefinition } from "../internal/column-state.js"
import * as Casing from "../internal/casing.js"
import * as BaseTable from "../internal/table.js"
import type { TableFieldMap } from "../internal/schema-derivation.js"
import { make as makeTable } from "../standard/table.js"
import { type LogicalIdentifier, validateIdentifier } from "./internal/schema-identifier.js"
import type { SequenceInput, SequenceOptions } from "./sequence.js"
import { domainForSchema, type DomainFactory } from "./domain.js"
import { forSchema as viewForSchema } from "./view.js"
import { enumType, sequence, type EnumDefinition, type EnumValues, type SequenceDefinition } from "./schema-management.js"

type InlinePrimaryKeyKeys<Fields extends TableFieldMap> = Extract<{
  [K in keyof Fields]: Fields[K]["metadata"]["primaryKey"] extends true ? K : never
}[keyof Fields], string>

type FieldDialect<Column extends AnyColumnDefinition> = Column[typeof ColumnTypeId]["dbType"]["dialect"]

type ValidatePostgresSchemaFields<Fields extends TableFieldMap> = {
  [K in keyof Fields]: Exclude<FieldDialect<Fields[K]>, "standard" | "postgres"> extends never ? Fields[K] : never
}

type SchemaTable<Name extends string, Fields extends TableFieldMap, SchemaName extends string, C extends Casing.Settings> =
  Cased<C, BaseTable.TableDefinition<Name, Fields, InlinePrimaryKeyKeys<Fields>, "schema", SchemaName>>

type ValidatePostgresSchemaTable<
  Table extends BaseTable.TableDefinition<any, any, any, any, any, any>
> = Table extends BaseTable.TableDefinition<any, infer Fields extends TableFieldMap, any, any, any, any>
  ? BaseTable.TableDefinition<any, Fields & ValidatePostgresSchemaFields<Fields>, any, any, any, any>
  : never

interface RebindSchema<SchemaName extends string> extends Casing.Factory {
  readonly result: SchemaNamespace<SchemaName, Extract<this["settings"], Casing.Settings>>
}

type Cased<C extends Casing.Settings, Table> = C extends undefined ? Table : Casing.Cased<Table, C>
type ValidName<C extends Casing.Settings, K extends Casing.Category, N extends string> =
  [N] extends [never] ? unknown : [LogicalIdentifier<C, K, N>] extends [never] ? never : unknown
type TableNames<
  C extends Casing.Settings, Fields extends TableFieldMap,
  T = SchemaTable<string, Fields, string, C>
> = ValidName<C, "columns", Casing.FieldNames<Fields>> &
  ([C] extends [undefined] ? unknown :
    Casing.Distinct<C, "columns", Casing.FieldNames<Fields>> &
    (T extends BaseTable.AnyTable
      ? Casing.Distinct<C, "constraints", BaseTable.KnownConstraintNames<T>> &
        Casing.Distinct<C, "indexes", BaseTable.KnownIndexNames<T>>
      : unknown))

type AttachedNames<C extends Casing.Settings, S extends string, T extends BaseTable.AnyTable> =
  ValidName<C, "tables", T[typeof BaseTable.TypeId]["baseName"]> & ValidName<C, "schemas", S> &
  TableNames<C, T[typeof BaseTable.TypeId]["fields"], T>

export type SchemaNamespace<SchemaName extends string, C extends Casing.Settings = undefined> = Pipeable & {
  readonly schemaName: SchemaName
  // Keep TableDefinition explicit in the result for portable consumer declarations.
  readonly table: <
    Name extends string,
    Fields extends TableFieldMap,
    const Options extends BaseTable.CheckedOptions<SchemaTable<Name, Fields, SchemaName, C>, Options>
  >(
    name: LogicalIdentifier<C, "tables", Name> & NoInfer<TableNames<C, Fields>>,
    fields: Fields & BaseTable.NonEmptyFieldMap<Fields, Name, SchemaName> & ValidatePostgresSchemaFields<Fields>,
    ...options: BaseTable.DeclaredOptionInputs<SchemaTable<Name, Fields, SchemaName, C>, Options>
  ) => BaseTable.ApplyDeclaredOptions<
    Cased<C, BaseTable.TableDefinition<Name, Fields, InlinePrimaryKeyKeys<Fields>, "schema", SchemaName>>, Options
  >
  readonly domain: DomainFactory<Casing.Name<C, "schemas", SchemaName>, C>
  readonly view: ReturnType<typeof viewForSchema<SchemaName, C>>
  readonly enum: <
    Name extends string,
    const Values extends readonly [string, ...string[]]
  >(
    name: LogicalIdentifier<C, "types", Name>,
    values: EnumValues<Values>
  ) => EnumDefinition<Casing.Name<C, "types", Name>, Values, Casing.Name<C, "schemas", SchemaName>>
  readonly sequence: <
    Name extends string, const O extends SequenceOptions = SequenceOptions
  >(
    name: LogicalIdentifier<C, "sequences", Name>,
    options?: SequenceInput<O>
  ) => SequenceDefinition<Casing.Name<C, "sequences", Name>, Casing.Name<C, "schemas", SchemaName>, [Name, O]>
  readonly withSchema: <
    Table extends BaseTable.TableDefinition<any, any, any, any, any, any>
  >(table: Table & ValidatePostgresSchemaTable<Table> & NoInfer<
    AttachedNames<Casing.Merged<C, Casing.Of<Table>>, SchemaName, Table>
  >) => Cased<Casing.Merged<C, Casing.Of<Table>>, BaseTable.TableDefinition<
    Table[typeof BaseTable.TypeId]["name"],
    Table[typeof BaseTable.TypeId]["fields"],
    Table[typeof BaseTable.TypeId]["primaryKey"][number],
    Table[typeof BaseTable.TypeId]["kind"],
    SchemaName,
    Table[typeof BaseTable.TypeId]["conflictArbiters"][number],
    BaseTable.CheckDialectsOf<Table> | BaseTable.CheckFeaturesOf<Table>,
    Table[typeof BaseTable.TypeId]["baseName"],
    BaseTable.DeclaredNames<Table>,
    BaseTable.ForeignKeyTargetsOf<Table>
  >>
  readonly [Casing.TypeId]: Casing.FactoryState<C, RebindSchema<SchemaName>>
  readonly withCasing: <const Override extends Casing.Options>(options: Override) =>
    SchemaNamespace<SchemaName, Casing.Merged<C, Override>>
}

const SchemaProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  }
}

type CasingOf<O extends { readonly casing?: Casing.Options }> = "casing" extends keyof O ? O["casing"] : undefined

const validateTableNames = (casing: Casing.Settings, name: string, fields: TableFieldMap) => {
  validateIdentifier(Casing.applyCategory(casing, "tables", name))
  for (const field of Object.keys(fields)) validateIdentifier(Casing.applyCategory(casing, "columns", field))
}

export const make = <SchemaName extends string, const O extends { readonly casing?: Casing.Options } = {}>(
  schemaName: LogicalIdentifier<NoInfer<CasingOf<O>>, "schemas", SchemaName>,
  options?: O & { readonly casing?: Casing.Options }
): SchemaNamespace<SchemaName, CasingOf<O>> => {
  const physicalSchemaName = Casing.applyCategory(options?.casing, "schemas", schemaName)
  validateIdentifier(physicalSchemaName)
  const namespace = Object.create(SchemaProto)
  namespace.schemaName = schemaName
  namespace.table = ((name: string, fields: any, ...declaredOptions: any[]) => {
    validateTableNames(options?.casing, name, fields)
    let table = makeTable<string, TableFieldMap, string>(name, fields, schemaName)
    for (const option of declaredOptions) {
      table = option(table)
    }
    return options?.casing === undefined ? table : BaseTable.withCasing(table as any, options?.casing)
  }) as SchemaNamespace<SchemaName, CasingOf<O>>["table"]
  namespace.domain = domainForSchema(physicalSchemaName, options?.casing)
  namespace.view = viewForSchema(schemaName, options?.casing)
  namespace.enum = (name: string, values: readonly [string, ...string[]]) =>
    enumType(Casing.applyCategory(options?.casing, "types", name), values, physicalSchemaName)
  namespace.sequence = (name: string, sequenceOptions?: SequenceOptions) =>
    sequence(Casing.applyCategory(options?.casing, "sequences", name), physicalSchemaName, sequenceOptions)
  namespace.withSchema = <
    Table extends BaseTable.TableDefinition<any, any, any, any, any, any>
  >(table: Table & ValidatePostgresSchemaTable<Table>) => {
    const state = table[BaseTable.TypeId]
    const casing = Casing.merge(options?.casing, state.casing)
    validateIdentifier(Casing.applyCategory(casing, "schemas", schemaName))
    validateTableNames(casing, state.baseName, state.fields)
    return BaseTable.withSchema(table, schemaName, options?.casing)
  }
  namespace[Casing.TypeId] = {
    casing: options?.casing
  }
  namespace.withCasing = (override: Casing.Options) =>
    make<string, { readonly casing?: Casing.Options }>(schemaName, { casing: Casing.merge(options?.casing, override) })
  return namespace as SchemaNamespace<SchemaName, CasingOf<O>>
}
