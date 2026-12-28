import type { WithoutStoredJson, WithStoredJson } from "./json/storage.js"
import type * as Brand from "effect/Brand"
import * as Schema from "effect/Schema"

import * as Expression from "./scalar.js"
import type { CanCastDbType } from "./datatypes/lookup.js"
import {
  BigIntStringSchema,
  InstantStringSchema,
  LocalDateStringSchema,
  DecimalStringSchema,
  LocalDateTimeStringSchema,
  LocalTimeStringSchema,
  OffsetTimeStringSchema,
  type LocalDateString,
  type LocalTimeString,
  type OffsetTimeString,
  type InstantString,
  type DecimalString,
  type LocalDateTimeString,
  type BigIntString
} from "./runtime/value.js"
import {
  type AnyBoundColumn,
  type AnyColumnDefinition,
  type BaseSelectType,
  type BoundColumn,
  BoundColumnTypeId,
  ColumnTypeId,
  type DdlExpression,
  type ColumnDefinition,
  type ColumnUniqueOptions,
  type ColumnReference,
  type ColumnIndexOptions,
  type HasDefault,
  type InsertType,
  type IsGenerated,
  type IsNullable,
  type IsPrimaryKey,
  makeColumnDefinition,
  type ReferencesOf,
  remapColumnDefinition,
  type SelectType,
  type UpdateType
} from "./column-state.js"
import type { ExpressionRequirements } from "./query/plan-types.js"
import type { NonEmptyStringInput } from "./table-options.js"

type ReferentialAction = "noAction" | "restrict" | "cascade" | "setNull" | "setDefault"

/** A scalar codec does not change the referenced SQL column type. */
type ReferenceDb<Column extends AnyColumnDefinition, Db = Column[typeof ColumnTypeId]["dbType"]> =
  Db extends Expression.DbType.Json<any, any> ? Db :
    Db extends Expression.DbType.Any ? WithoutStoredJson<Db> : never

type CompatibleReference<
  Self extends AnyColumnDefinition,
  Target extends AnyBoundColumn
> = [ReferenceDb<Self>] extends [ReferenceDb<Target>]
  ? [ReferenceDb<Target>] extends [ReferenceDb<Self>]
    ? Self
    : never
  : never

type NullableSelect<Select> = Select | null

type NullableColumn<Column extends AnyColumnDefinition> = ColumnDefinition<
  NullableSelect<SelectType<Column>>,
  NullableSelect<InsertType<Column>>,
  NullableSelect<UpdateType<Column>>,
  Column[typeof ColumnTypeId]["dbType"],
  true,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column>

type PrimaryKeyColumn<Column extends AnyColumnDefinition> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  false,
  HasDefault<Column>,
  IsGenerated<Column>,
  true,
  true,
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column>

type UniqueColumn<Column extends AnyColumnDefinition> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  true,
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column>

type IndexedColumn<Column extends AnyColumnDefinition> = Column & {
  readonly metadata: { readonly index: ColumnIndexOptions }
}

// Keep exported declarations independent of the expression tree's private symbols.
type DdlDialect<Value> = Value extends Expression.Any
  ? string extends Value[Expression.TypeId]["dialect"] ? never : Exclude<Value[Expression.TypeId]["dialect"], "standard">
  : never

type DdlRequirements<Value> = [ExpressionRequirements<Value> | DdlDialect<Value>] extends [never]
  ? {}
  : {
      readonly __effect_qb_ddl_requirements__?: ExpressionRequirements<Value>
      readonly __effect_qb_ddl_dialect__?: DdlDialect<Value>
    }

type HasDefaultColumn<Column extends AnyColumnDefinition, Value extends DdlExpression> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  true,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column, true> & DdlRequirements<Value>

type DdlTypedColumn<Column extends AnyColumnDefinition> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column>

type DriverValueMappedColumn<Column extends AnyColumnDefinition> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>,
  Column[typeof ColumnTypeId]["dependencies"]
> & PreserveColumnModifiers<Column>

type GeneratedColumn<Column extends AnyColumnDefinition, Value extends DdlExpression> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  false,
  true,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column, true> & DdlRequirements<Value>

type ByDefaultIdentityColumn<Column extends AnyColumnDefinition> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  true,
  false,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column, true> & { readonly metadata: { readonly identity: { readonly generation: "byDefault" } } }

type AlwaysIdentityColumn<Column extends AnyColumnDefinition> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  false,
  true,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column, true> & { readonly metadata: { readonly identity: { readonly generation: "always" } } }

type CompatibleColumnExpression<
  Column extends AnyColumnDefinition,
  Value extends Expression.Any
> = [Expression.RuntimeOf<Value>] extends [SelectType<Column>]
  ? Column
  : CanCastDbType<
      Expression.DbTypeOf<Value>,
      Column[typeof ColumnTypeId]["dbType"],
      Column[typeof ColumnTypeId]["dbType"]["dialect"]
    > extends true
    ? Column
    : never

type CompatibleDdlExpression<
  Column extends AnyColumnDefinition,
  Value extends DdlExpression
> = Value extends Expression.Any ? CompatibleColumnExpression<Column, Value> : Column

type BaseInsertType<Column extends AnyColumnDefinition> = NonNullable<InsertType<Column>>

type BaseUpdateType<Column extends AnyColumnDefinition> = NonNullable<UpdateType<Column>>

type ReferencingColumn<
  Column extends AnyColumnDefinition,
  Target extends AnyBoundColumn
> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ColumnReference<Target>
> & PreserveColumnModifiers<Column>

type ForeignKeyOptions<Target extends AnyBoundColumn> = {
  readonly target: () => Target
  readonly name?: string
  readonly onUpdate?: ReferentialAction
  readonly onDelete?: ReferentialAction
  readonly deferrable?: boolean
  readonly initiallyDeferred?: boolean
}

type NonEmptyOptionNameInput<Options> = Options extends { readonly name: infer Name extends string }
  ? NonEmptyStringInput<Name> extends never ? never : unknown
  : unknown

type NonEmptyStringArrayInput<Values extends readonly string[]> =
  [Extract<Values[number], "">] extends [never] ? unknown : never

type NonEmptyIndexMethodInput<Options> = Options extends { readonly method: infer Method extends string }
  ? NonEmptyStringInput<Method> extends never ? never : unknown
  : unknown

type NonEmptyIndexIncludeInput<Options> = Options extends { readonly include: infer Include extends readonly string[] }
  ? NonEmptyStringArrayInput<Include>
  : unknown

type NonEmptyIndexOperatorClassInput<Options> = Options extends { readonly operatorClass: infer OperatorClass extends string }
  ? NonEmptyStringInput<OperatorClass> extends never ? never : unknown
  : unknown

type NonEmptyIndexCollationInput<Options> = Options extends { readonly collation: infer Collation extends string }
  ? NonEmptyStringInput<Collation> extends never ? never : unknown
  : unknown

type NonEmptyIndexMetadataInput<Options> =
  & NonEmptyOptionNameInput<Options>
  & NonEmptyIndexMethodInput<Options>
  & NonEmptyIndexIncludeInput<Options>
  & NonEmptyIndexOperatorClassInput<Options>
  & NonEmptyIndexCollationInput<Options>

type SchemaCompatibleColumn<
  Column extends AnyColumnDefinition,
  SchemaType extends Schema.Top
> = [BaseSelectType<Column>] extends [Schema.Codec.Encoded<SchemaType>]
  ? Column
  : never

type ColumnSchemaOutput<
  Column extends AnyColumnDefinition,
  SchemaType extends Schema.Top
> = IsNullable<Column> extends true
  ? Schema.Schema.Type<SchemaType> | null
  : Schema.Schema.Type<SchemaType>

type ColumnWithSchema<
  Column extends AnyColumnDefinition,
  SchemaType extends Schema.Top
> = ColumnDefinition<
  ColumnSchemaOutput<Column, SchemaType>,
  ColumnSchemaOutput<Column, SchemaType>,
  ColumnSchemaOutput<Column, SchemaType>,
  WithStoredJson<Column[typeof ColumnTypeId]["dbType"], Schema.Codec.Encoded<SchemaType>, Schema.Schema.Type<SchemaType>>,
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>,
  Column[typeof ColumnTypeId]["dependencies"]
> & PreserveColumnModifiers<Column>

type BrandNameOf<Column extends AnyBoundColumn> =
  `${Column[typeof BoundColumnTypeId]["tableName"]}.${Column[typeof BoundColumnTypeId]["columnName"]}`

type BrandedValue<
  Value,
  BrandName extends string
> = [Extract<Value, null | undefined>] extends [never]
  ? Value & Brand.Brand<BrandName>
  : Exclude<Value, null | undefined> & Brand.Brand<BrandName> | Extract<Value, null | undefined>

type BrandMetadata<Column extends AnyColumnDefinition> = PreserveColumnModifiers<Column> & {
  readonly metadata: { readonly brand: true }
}

/** Carry inline modifiers through remapping, replacing SQL requirements when the expression changes. */
export type PreserveColumnModifiers<Column extends AnyColumnDefinition, ReplaceDdl extends boolean = false> =
  (Column["metadata"]["brand"] extends true ? { readonly metadata: { readonly brand: true } } : {}) &
  (Column["metadata"] extends { readonly index: ColumnIndexOptions }
    ? { readonly metadata: { readonly index: ColumnIndexOptions } } : {}) &
  (ReplaceDdl extends true ? {}
    : Column["metadata"] extends { readonly identity: infer Identity }
      ? { readonly metadata: { readonly identity: Identity } }
      : Column["metadata"]["defaultValue"] extends undefined
        ? { readonly metadata: { readonly defaultValue?: never } }
      : "__effect_qb_ddl_requirements__" extends keyof Column
        ? Pick<Column, Extract<keyof Column, "__effect_qb_ddl_requirements__" | "__effect_qb_ddl_dialect__">>
        : {})

type BrandedBoundColumn<
  Column extends AnyBoundColumn
> = BoundColumn<
  BrandedValue<SelectType<Column>, BrandNameOf<Column>>,
  BrandedValue<InsertType<Column>, BrandNameOf<Column>>,
  BrandedValue<UpdateType<Column>, BrandNameOf<Column>>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>,
  Column[typeof BoundColumnTypeId]["tableName"],
  Column[typeof BoundColumnTypeId]["columnName"],
  Column[typeof BoundColumnTypeId]["baseTableName"]
> & BrandMetadata<Column>

type BrandMarkedColumn<
  Column extends AnyColumnDefinition
> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>,
  Column[typeof ColumnTypeId]["dependencies"]
> & BrandMetadata<Column>

export interface ArrayOptions {
  readonly nullableElements?: boolean
}

export type NumericOptions =
  | {
    readonly precision?: undefined
    readonly scale?: undefined
  }
  | {
    readonly precision: number
    readonly scale?: number
  }

type ArrayElementSelect<
  Column extends AnyColumnDefinition,
  Options extends ArrayOptions | undefined
> = Options extends { readonly nullableElements: true }
  ? NullableSelect<BaseSelectType<Column>>
  : BaseSelectType<Column>

type ArrayElementInsert<
  Column extends AnyColumnDefinition,
  Options extends ArrayOptions | undefined
> = Options extends { readonly nullableElements: true }
  ? NullableSelect<BaseInsertType<Column>>
  : BaseInsertType<Column>

type ArrayElementUpdate<
  Column extends AnyColumnDefinition,
  Options extends ArrayOptions | undefined
> = Options extends { readonly nullableElements: true }
  ? NullableSelect<BaseUpdateType<Column>>
  : BaseUpdateType<Column>

type ArrayColumn<
  Column extends AnyColumnDefinition,
  Options extends ArrayOptions | undefined = undefined
> = ColumnDefinition<
  ReadonlyArray<ArrayElementSelect<Column, Options>>,
  ReadonlyArray<ArrayElementInsert<Column, Options>>,
  ReadonlyArray<ArrayElementUpdate<Column, Options>>,
  Expression.DbType.Array<
    Column[typeof ColumnTypeId]["dbType"]["dialect"],
    Column[typeof ColumnTypeId]["dbType"],
    `${Column[typeof ColumnTypeId]["dbType"]["kind"]}[]`
  >,
  IsNullable<Column>,
  Column["metadata"]["defaultValue"] extends undefined ? false : HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>,
  Column[typeof ColumnTypeId]["dependencies"]
> & PreserveColumnModifiers<Column>

const mapColumn = <
  Column extends AnyColumnDefinition,
  Next extends AnyColumnDefinition
>(
  column: Column,
  metadata: AnyColumnDefinition["metadata"]
): Next => remapColumnDefinition(column as any, {
  metadata
}) as Next

const isColumnDefinitionValue = (value: unknown): value is AnyColumnDefinition =>
  typeof value === "object" && value !== null && ColumnTypeId in value

const primitive = <Type, Db extends Expression.DbType.Any>(
  schema: Schema.Schema<Type>,
  dbType: Db
): ColumnDefinition<Type, Type, Type, Db, false, false, false, false, false, undefined> =>
  makeColumnDefinition(schema as Schema.Schema<NonNullable<Type>>, {
    dbType,
    nullable: false,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    unique: false,
    references: undefined
  })

type ColumnModule<
  Dialect extends string,
  UuidKind extends string,
  TextKind extends string,
  IntKind extends string,
  NumberKind extends string,
  BooleanKind extends string,
  DateKind extends string,
  TimestampKind extends string,
  JsonKind extends string
> = {
  readonly custom: <
    SchemaType extends Schema.Top,
    Db extends Expression.DbType.Any
  >(
    schema: SchemaType,
    dbType: Db
  ) => ColumnDefinition<
    Schema.Schema.Type<SchemaType>,
    Schema.Schema.Type<SchemaType>,
    Schema.Schema.Type<SchemaType>,
    Db,
    false,
    false,
    false,
    false,
    false,
    undefined
  >
  readonly uuid: () => ColumnDefinition<string, string, string, Expression.DbType.Base<Dialect, UuidKind>, false, false, false, false, false, undefined>
  readonly text: () => ColumnDefinition<string, string, string, Expression.DbType.Base<Dialect, TextKind>, false, false, false, false, false, undefined>
  readonly int: () => ColumnDefinition<number, number, number, Expression.DbType.Base<Dialect, IntKind>, false, false, false, false, false, undefined>
  readonly number: (options?: NumericOptions) => ColumnDefinition<DecimalString, DecimalString, DecimalString, Expression.DbType.Base<Dialect, NumberKind>, false, false, false, false, false, undefined>
  readonly boolean: () => ColumnDefinition<boolean, boolean, boolean, Expression.DbType.Base<Dialect, BooleanKind>, false, false, false, false, false, undefined>
  readonly date: () => ColumnDefinition<LocalDateString, LocalDateString, LocalDateString, Expression.DbType.Base<Dialect, DateKind>, false, false, false, false, false, undefined>
  readonly timestamp: () => ColumnDefinition<LocalDateTimeString, LocalDateTimeString, LocalDateTimeString, Expression.DbType.Base<Dialect, TimestampKind>, false, false, false, false, false, undefined>
  readonly json: <SchemaType extends Schema.Top>(
    schema: SchemaType
  ) => ColumnDefinition<
    Schema.Schema.Type<SchemaType>,
    Schema.Schema.Type<SchemaType>,
    Schema.Schema.Type<SchemaType>,
    Expression.DbType.Json<Dialect, JsonKind>,
    false,
    false,
    false,
    false,
    false,
    undefined
  >
}

/** Replaces a column's runtime schema while preserving its SQL type metadata. */
export const schema = <SchemaType extends Schema.Top>(nextSchema: SchemaType) =>
  <Column extends AnyColumnDefinition>(
    column: SchemaCompatibleColumn<Column, SchemaType>
  ): ColumnWithSchema<Column, SchemaType> =>
    remapColumnDefinition(column as AnyColumnDefinition, {
      schema: nextSchema
    }) as ColumnWithSchema<Column, SchemaType>

type BrandResult<Column extends AnyColumnDefinition> = Column extends AnyBoundColumn
  ? BrandedBoundColumn<Column>
  : BrandMarkedColumn<Column>

/** Brands a column with its `table.column` provenance. */
export const brand = <Column extends AnyColumnDefinition>(
  column: Column
): BrandResult<Column> => {
  if (BoundColumnTypeId in column) {
    const boundColumn = column as unknown as AnyBoundColumn
    return remapColumnDefinition(boundColumn, {
      metadata: {
        ...boundColumn.metadata,
        brand: true
      }
    }) as BrandResult<Column>
  }
  return remapColumnDefinition(column, {
    metadata: {
      ...column.metadata,
      brand: true
    }
  }) as BrandResult<Column>
}

/** Marks a column as nullable. Nullable columns decode as `T | null`. */
export const nullable = <Column extends AnyColumnDefinition>(
  column: Column[typeof ColumnTypeId]["primaryKey"] extends true ? never :
    Column[typeof ColumnTypeId]["dbType"] extends { readonly domainNotNull: true } ? never : Column
): NullableColumn<Column> => {
  const dbType = column.metadata.dbType
  if ("domainNotNull" in dbType && dbType.domainNotNull === true) {
    throw new Error("A column of a NOT NULL domain cannot be nullable")
  }
  return mapColumn(column, {
    ...column.metadata,
    nullable: true
  }) as NullableColumn<Column>
}

/** Marks a column as a primary key. Primary keys are always unique and non-null. */
export const primaryKey = <Column extends AnyColumnDefinition>(
  column: Column[typeof ColumnTypeId]["nullable"] extends true ? never : Column
): PrimaryKeyColumn<Column> =>
  mapColumn(column, {
    ...column.metadata,
    nullable: false,
    primaryKey: true,
    unique: true
  }) as PrimaryKeyColumn<Column>

type UniqueModifier = {
  <Column extends AnyColumnDefinition>(column: Column): UniqueColumn<Column>
  readonly options: <const Options extends ColumnUniqueOptions>(
    options: Options & NonEmptyOptionNameInput<Options>
  ) => <Column extends AnyColumnDefinition>(column: Column) => UniqueColumn<Column>
}

/** Marks a column as unique. */
export const unique: UniqueModifier = Object.assign(
  <Column extends AnyColumnDefinition>(column: Column): UniqueColumn<Column> =>
    mapColumn(column, {
      ...column.metadata,
      unique: true
    }) as UniqueColumn<Column>,
  {
    options: <const Options extends ColumnUniqueOptions>(options: Options) =>
      <Column extends AnyColumnDefinition>(column: Column): UniqueColumn<Column> =>
        mapColumn(column, {
          ...column.metadata,
          unique: true,
          uniqueConstraint: options
        }) as UniqueColumn<Column>
  }
)

/** Marks a column as having a database default expression and therefore optional on insert. */
export const default_ = <Value extends DdlExpression>(value: Value) =>
  <Column extends AnyColumnDefinition>(
    column: Column[typeof ColumnTypeId]["generated"] extends true ? never : CompatibleDdlExpression<Column, Value>
  ): HasDefaultColumn<Column, Value> =>
    mapColumn(column, {
      ...column.metadata,
      hasDefault: true,
      defaultValue: value,
      generatedValue: undefined,
      identity: undefined
    }) as HasDefaultColumn<Column, Value>

/** Marks a column as generated by the database expression and omitted from insert/update. */
export const generated = <Value extends DdlExpression>(value: Value) =>
  <Column extends AnyColumnDefinition>(
    column: Column[typeof ColumnTypeId]["hasDefault"] extends true ? never : CompatibleDdlExpression<Column, Value>
  ): GeneratedColumn<Column, Value> =>
    mapColumn(column, {
      ...column.metadata,
      generated: true,
      hasDefault: false,
      defaultValue: undefined,
      generatedValue: value,
      identity: undefined
    }) as GeneratedColumn<Column, Value>

/** Preserves the exact SQL type used for DDL rendering. */
export const ddlType = <SqlType extends string>(sqlType: NonEmptyStringInput<SqlType>) =>
  <Column extends AnyColumnDefinition>(column: Column): DdlTypedColumn<Column> =>
    mapColumn(column, {
      ...column.metadata,
      ddlType: sqlType as SqlType
    }) as DdlTypedColumn<Column>

/** Overrides how a column crosses the SQL driver boundary. */
export const driverValueMapping = (mapping: Expression.DriverValueMapping) =>
  <Column extends AnyColumnDefinition>(column: Column): DriverValueMappedColumn<Column> =>
    mapColumn(column, {
      ...column.metadata,
      driverValueMapping: mapping
    }) as DriverValueMappedColumn<Column>

/** Marks a column as a Postgres array type. */
export const array = <Options extends ArrayOptions | undefined = undefined>(
  options?: Options
) =>
  <Column extends AnyColumnDefinition>(
    column: Options extends { readonly nullableElements: true }
      ? Column["metadata"]["dbType"] extends { readonly domainNotNull: true } ? never : Column
      : Column
  ): ArrayColumn<Column, Options> => {
    const dbType = column.metadata.dbType
    if (options?.nullableElements && "domainNotNull" in dbType && dbType.domainNotNull === true) {
      throw new Error("An array of a NOT NULL domain cannot contain null elements")
    }
    return remapColumnDefinition(column as AnyColumnDefinition, {
      schema: Schema.Array(options?.nullableElements ? Schema.NullOr(column.schema) : column.schema),
      metadata: {
        ...column.metadata,
        // A domain's scalar default is not a default for an array of that domain.
        hasDefault: "domainNotNull" in dbType && !column.metadata.defaultValue ? false : column.metadata.hasDefault,
        dbType: {
          dialect: column.metadata.dbType.dialect,
          kind: `${column.metadata.dbType.kind}[]`,
          element: column.metadata.dbType
        } as Expression.DbType.Array<
          Column[typeof ColumnTypeId]["dbType"]["dialect"],
          Column[typeof ColumnTypeId]["dbType"],
          `${Column[typeof ColumnTypeId]["dbType"]["kind"]}[]`
        >,
        ddlType: `${column.metadata.ddlType ?? column.metadata.dbType.kind}[]`
      }
    }) as ArrayColumn<Column, Options>
  }

/** Marks a column as indexed. */
type IndexPipe = <Column extends AnyColumnDefinition>(column: Column) => IndexedColumn<Column>

export function index<Column extends AnyColumnDefinition>(
  column: Column
): IndexedColumn<Column>
export function index<const Options extends ColumnIndexOptions>(
  options: Options & NonEmptyIndexMetadataInput<Options>
): <Column extends AnyColumnDefinition>(column: Column) => IndexedColumn<Column>
export function index(arg: AnyColumnDefinition | ColumnIndexOptions): IndexedColumn<AnyColumnDefinition> | IndexPipe {
  if (isColumnDefinitionValue(arg)) {
    return mapColumn(arg, {
      ...arg.metadata,
      index: arg.metadata.index ?? {}
    })
  }
  const options = (arg ?? {}) as ColumnIndexOptions
  return <Column extends AnyColumnDefinition>(
    column: Column
  ): IndexedColumn<Column> =>
    mapColumn(column, {
      ...column.metadata,
      index: options
    })
}

/** Marks a column as `generated by default as identity`. */
export const identityByDefault = <Column extends AnyColumnDefinition>(
  column: Column[typeof ColumnTypeId]["generated"] extends true ? never : Column
): ByDefaultIdentityColumn<Column> =>
  mapColumn(column, {
    ...column.metadata,
    hasDefault: true,
    generated: false,
    defaultValue: undefined,
    generatedValue: undefined,
    identity: {
      generation: "byDefault"
    }
  }) as ByDefaultIdentityColumn<Column>

/** Marks a column as `generated always as identity`. */
export const identityAlways = <Column extends AnyColumnDefinition>(
  column: Column[typeof ColumnTypeId]["hasDefault"] extends true ? never : Column
): AlwaysIdentityColumn<Column> =>
  mapColumn(column, {
    ...column.metadata,
    hasDefault: false,
    generated: true,
    defaultValue: undefined,
    generatedValue: undefined,
    identity: {
      generation: "always"
    }
  }) as AlwaysIdentityColumn<Column>

/**
 * Attaches a lazy foreign-key reference to another bound column.
 *
 * The base, non-null select types must match.
 */
type ForeignKeyPipe<Target extends AnyBoundColumn = AnyBoundColumn> = <Column extends AnyColumnDefinition>(
  column: CompatibleReference<Column, Target>
) => ReferencingColumn<Column, Target>

export function foreignKey<Target extends AnyBoundColumn>(
  target: () => Target
): <Column extends AnyColumnDefinition>(
  column: CompatibleReference<Column, Target>
) => ReferencingColumn<Column, Target>
export function foreignKey<const Options extends ForeignKeyOptions<AnyBoundColumn>>(
  options: Options & NonEmptyOptionNameInput<Options>
): <Column extends AnyColumnDefinition>(
  column: CompatibleReference<Column, ReturnType<Options["target"]>>
) => ReferencingColumn<Column, ReturnType<Options["target"]>>
export function foreignKey(arg: (() => AnyBoundColumn) | ForeignKeyOptions<AnyBoundColumn>): ForeignKeyPipe {
  if (typeof arg === "function") {
    const target = arg as () => AnyBoundColumn
    return <Column extends AnyColumnDefinition>(
      column: CompatibleReference<Column, AnyBoundColumn>
    ): ReferencingColumn<Column, AnyBoundColumn> =>
      mapColumn(column, {
        ...column.metadata,
        references: { target }
      }) as ReferencingColumn<Column, AnyBoundColumn>
  }
  const options = arg as ForeignKeyOptions<AnyBoundColumn>
  return <Column extends AnyColumnDefinition>(
    column: CompatibleReference<Column, ReturnType<typeof options.target>>
  ): ReferencingColumn<Column, ReturnType<typeof options.target>> =>
    mapColumn(column, {
      ...column.metadata,
      references: options
    }) as ReferencingColumn<Column, ReturnType<typeof options.target>>
}

export const references = <Target extends AnyBoundColumn>(target: () => Target) =>
  foreignKey(target)

/** Convenience alias for any column definition. */
export type Any = AnyColumnDefinition
/** Convenience alias for any bound column. */
export type AnyBound = BoundColumn<any, any, any, any, any, any, any, any, any, any, any, any>

export { default_ as default }
