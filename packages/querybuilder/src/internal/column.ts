import { assertPostgresParameters, type PostgresParameters, type PostgresTypeParameters, validatePostgresType } from "./ddl-parameters.js"
import { validateDdlExpression, type ComputedState, type MatchingCustomCast, type ValidDdlExpression } from "./ddl-validation.js"
import type { TableFieldMap } from "./schema-derivation.js"
import type { WithoutStoredJson } from "./json/storage.js"
import type { MappedWrite, WithColumnCodec } from "./query/preserved-write.js"
import * as Schema from "effect/Schema"

import * as Expression from "./scalar.js"
import type { AssignableExpression, AssignmentFeature } from "./coercion/assignment.js"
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
  type BrandIdentity,
  type BrandedValue,
  type BrandState,
  type ColumnBrand,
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
  type PreserveChecks,
  type ReferencesOf,
  remapColumnDefinition,
  type SelectType,
  type UpdateType
} from "./column-state.js"
import type { ExpressionRequirements } from "./query/plan-types.js"
import type { ForeignKeyTargets, NonEmptyStringInput, ReferenceStorage, ValidDeferral } from "./table-options.js"

type ReferentialAction = "noAction" | "restrict" | "cascade" | "setNull" | "setDefault"

// A codec, input validation, or DDL size annotation does not change
// the SQL type's equality operator used by a foreign key.
type InputKeys = "inputLength" | "inputPrecision" | "inputScale" | "__effect_qb_strict_input__" | "__effect_qb_ddl_feature__"
type Unqualified<Db> = [Extract<keyof Db, InputKeys>] extends [never] ? Db : Omit<Db, InputKeys>
type ReferenceDb<Column extends AnyColumnDefinition, Db = ReferenceStorage<Column[typeof ColumnTypeId]["dbType"]>> =
  Db extends Expression.DbType.Json<any, any> ? Unqualified<Db> :
    Db extends Expression.DbType.Any ? Unqualified<WithoutStoredJson<Db>> : Db

export type CompatibleReference<
  Self extends AnyColumnDefinition,
  Target extends AnyBoundColumn
> = [ReferenceDb<Self>] extends [ReferenceDb<Target>]
  ? [ReferenceDb<Target>] extends [ReferenceDb<Self>]
    ? Self
    : never
  : [ReferenceDb<Target>] extends [ForeignKeyTargets<ReferenceDb<Self>>] ? Self : never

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

export type IndexedColumn<Column extends AnyColumnDefinition, Options extends ColumnIndexOptions = ColumnIndexOptions> = Column & {
  readonly metadata: { readonly index: Options }
}

// Keep exported declarations independent of the expression tree's private symbols.
type DdlDialect<Value> = Value extends Expression.Any
  ? string extends Value[Expression.TypeId]["dialect"] ? never : Exclude<Value[Expression.TypeId]["dialect"], "standard">
  : never

type DdlRequirements<Value, Column, Requirements = ExpressionRequirements<Value> | AssignmentFeature<Column, Value>> =
  [Requirements | DdlDialect<Value>] extends [never]
  ? {}
  : {
      readonly __effect_qb_ddl_requirements__?: Requirements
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
> & PreserveColumnModifiers<Column, true> & DdlRequirements<Value, Column> & ComputedState<Value, "default">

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
  MappedWrite<Column[typeof ColumnTypeId]["dbType"]>,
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
> & PreserveColumnModifiers<Column, true> & DdlRequirements<Value, Column> & ComputedState<Value, "generated">

const identityKinds = ["int", "int2", "int4", "int8", "integer", "smallint", "bigint"] as const

type IdentityColumn<Column extends AnyColumnDefinition, Generation extends "always" | "byDefault"> = ColumnDefinition<
  SelectType<Column>,
  InsertType<Column>,
  UpdateType<Column>,
  Column[typeof ColumnTypeId]["dbType"],
  false,
  Generation extends "byDefault" ? true : false,
  Generation extends "always" ? true : false,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>
> & PreserveColumnModifiers<Column, true> & { readonly metadata: { readonly identity: { readonly generation: Generation } } }

type CompatibleColumnExpression<
  Column extends AnyColumnDefinition,
  Value extends Expression.Any
> = AssignableExpression<Column, Value> extends true
  ? Column["metadata"]["dbType"] extends { readonly textSearchConfig: infer Expected }
    ? Expression.DbTypeOf<Value> extends { readonly textSearchConfig: infer Actual }
      ? [Actual & Expected] extends [never] ? never : Column
      : Column
    : Column
  : MatchingCustomCast<Column, Value>

type CompatibleDdlExpression<
  Column extends AnyColumnDefinition,
  Value extends DdlExpression
> = Value extends Expression.Any ? CompatibleColumnExpression<Column, Value> : Column

type ReferencingColumn<
  Column extends AnyColumnDefinition,
  Ref extends ColumnReference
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
  Ref
> & PreserveColumnModifiers<Column>

type ForeignKeyOptions<Target extends AnyBoundColumn> = {
  readonly target: () => Target
  readonly strictActions?: boolean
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

export type NonEmptyIndexMetadataInput<Options> =
  & NonEmptyOptionNameInput<Options>
  & NonEmptyIndexMethodInput<Options>
  & NonEmptyIndexIncludeInput<Options>
  & NonEmptyIndexOperatorClassInput<Options>
  & NonEmptyIndexCollationInput<Options>
  & (Options extends { readonly predicate: infer Predicate }
      ? ValidDdlExpression<Predicate, TableFieldMap, string, "predicate"> : unknown)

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
  WithColumnCodec<Column[typeof ColumnTypeId]["dbType"], SchemaType>,
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>,
  Column[typeof ColumnTypeId]["dependencies"]
> & PreserveColumnModifiers<Column>

type BrandMetadata<Column extends AnyColumnDefinition, Brand extends ColumnBrand> =
  PreserveColumnModifiers<Column> & { readonly metadata: { readonly brand: Brand } }

/** Carry inline modifiers through remapping, replacing SQL requirements when the expression changes. */
export type PreserveColumnModifiers<
  Column extends AnyColumnDefinition,
  ReplaceDdl extends boolean = false,
  ReplaceChecks extends boolean = false
> =
  (ReplaceChecks extends true ? {} : PreserveChecks<Column>) &
  (Column["metadata"]["brand"] extends ColumnBrand ? { readonly metadata: { readonly brand: Column["metadata"]["brand"] } } : {}) &
  (Column["metadata"] extends { readonly uniqueConstraint: infer Options }
    ? { readonly metadata: { readonly uniqueConstraint: Options } } : {}) &
  (Column["metadata"] extends { readonly index: infer Options extends ColumnIndexOptions }
    ? { readonly metadata: { readonly index: Options } } : {}) &
  (ReplaceDdl extends true ? {}
    : Column["metadata"] extends { readonly identity: infer Identity }
      ? { readonly metadata: { readonly identity: Identity } }
      : Column["metadata"]["defaultValue"] extends undefined
        ? { readonly metadata: { readonly defaultValue?: never } }
      : Pick<Column, Extract<"__effect_qb_ddl_requirements__" | "__effect_qb_ddl_dialect__" | "__effect_qb_computed__", keyof Column>>)

type BrandedBoundColumn<
  Column extends AnyBoundColumn,
  Brand extends ColumnBrand,
  Id = BrandIdentity<
    Brand, Column[typeof BoundColumnTypeId]["tableName"], Column[typeof BoundColumnTypeId]["columnName"],
    Column[typeof BoundColumnTypeId]["schemaName"], Column[typeof BoundColumnTypeId]["baseTableName"]
  >
> = BoundColumn<
  BrandedValue<SelectType<Column>, Id>,
  BrandedValue<InsertType<Column>, Id>,
  BrandedValue<UpdateType<Column>, Id>,
  Column[typeof ColumnTypeId]["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  Column[typeof ColumnTypeId]["unique"],
  ReferencesOf<Column>,
  Column[typeof BoundColumnTypeId]["tableName"],
  Column[typeof BoundColumnTypeId]["columnName"],
  Column[typeof BoundColumnTypeId]["baseTableName"],
  Column[typeof BoundColumnTypeId]["schemaName"]
> & BrandMetadata<Column, Brand> & BrandState<Brand extends true ? never : Id> & {
  readonly __effect_qb_column_input__: Column
}

type BrandMarkedColumn<
  Column extends AnyColumnDefinition,
  Brand extends ColumnBrand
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
> & BrandMetadata<Column, Brand>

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

type ArrayValue<
  Column extends AnyColumnDefinition,
  Value,
  Options extends ArrayOptions | undefined
> = ReadonlyArray<NonNullable<Value> | (Options extends { readonly nullableElements: true } ? null : never)> |
  (IsNullable<Column> extends true ? null : never)

type ArrayInput<Column extends AnyColumnDefinition, Options extends ArrayOptions | undefined> =
  Column["metadata"] extends { readonly generated: false; readonly references: undefined } &
    ({ readonly hasDefault: false } | { readonly defaultValue?: never })
    ? Options extends { readonly nullableElements: true }
      ? Column["metadata"]["dbType"] extends { readonly domainNotNull: true } ? never : Column
      : Column
    : never

type ArrayColumn<
  Column extends AnyColumnDefinition,
  Options extends ArrayOptions | undefined = undefined
> = ColumnDefinition<
  ArrayValue<Column, SelectType<Column>, Options>,
  ArrayValue<Column, InsertType<Column>, Options>,
  ArrayValue<Column, UpdateType<Column>, Options>,
  Expression.DbType.Array<
    Column[typeof ColumnTypeId]["dbType"]["dialect"],
    Column[typeof ColumnTypeId]["dbType"],
    `${Column[typeof ColumnTypeId]["dbType"]["kind"]}[]`
  >,
  IsNullable<Column>,
  false,
  false,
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

type BrandResult<Column extends AnyColumnDefinition, Brand extends ColumnBrand> = Column extends AnyBoundColumn
  ? BrandedBoundColumn<Column, Brand>
  : BrandMarkedColumn<Column, Brand>

const markBrand = <const Brand extends ColumnBrand>(brand: Brand) =>
  <Column extends AnyColumnDefinition>(column: Column): BrandResult<Column, Brand> => {
    const result = remapColumnDefinition(column, { metadata: { ...column.metadata, brand } })
    if (BoundColumnTypeId in column) Object.defineProperty(result, "__effect_qb_column_input__", { value: column })
    return result as BrandResult<Column, Brand>
  }

export interface BrandModifier {
  <Column extends AnyColumnDefinition>(column: Column): BrandResult<Column, true>
  readonly qualified: <Column extends AnyColumnDefinition>(column: Column) => BrandResult<Column, "qualified">
  readonly as: <const Id extends string | symbol>(identity: Id & (string extends Id ? never : symbol extends Id ? never : unknown)) =>
    <Column extends AnyColumnDefinition>(column: Column) => BrandResult<Column, { readonly as: Id }>
}

/** Brand by query name, by qualified source, or by a caller-owned identity. */
export const brand: BrandModifier = Object.assign(markBrand(true), {
  /** Use schema, original table and column so aliases and referencing fields keep the key. */
  qualified: markBrand("qualified"),
  /** Reuse a literal name or a unique symbol for a key across declarations. */
  as: <const Id extends string | symbol>(identity: Id) => markBrand({ as: identity })
})

/** Marks a column as nullable. Nullable columns decode as `T | null`. */
export const nullable = <Column extends AnyColumnDefinition>(
  column: true extends Column[typeof ColumnTypeId]["primaryKey"] ? never :
    Column["metadata"] extends { readonly identity: unknown } ? never :
    Column[typeof ColumnTypeId]["dbType"] extends { readonly domainNotNull: true } ? never : Column
): NullableColumn<Column> => {
  const dbType = column.metadata.dbType
  if (column.metadata.primaryKey) throw new Error("A primary key column cannot be nullable")
  if (column.metadata.identity) throw new Error("An identity column cannot be nullable")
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
  column: true extends Column[typeof ColumnTypeId]["nullable"] ? never : Column
): PrimaryKeyColumn<Column> => {
  if (column.metadata.nullable) throw new Error("A primary key column cannot be nullable")
  return mapColumn(column, {
    ...column.metadata,
    nullable: false,
    primaryKey: true,
    unique: true
  }) as PrimaryKeyColumn<Column>
}

// Keep an omitted flag distinct from a caller-supplied optional boolean
// after intersecting with the general column metadata.
type UniqueOptions<Options> = Options extends unknown
  ? "deferrable" extends keyof Options ? Options : Options & { readonly deferrable?: never }
  : never

const uniqueOptions = <const Options extends ColumnUniqueOptions>(options: Options & NonEmptyOptionNameInput<Options> & ValidDeferral<Options>) =>
  <Column extends AnyColumnDefinition>(column: Column) =>
    mapColumn(column, {
      ...column.metadata,
      unique: true,
      uniqueConstraint: options
    }) as UniqueColumn<Column> & { readonly metadata: { readonly uniqueConstraint: UniqueOptions<Options> } }

type UniqueModifier = {
  <Column extends AnyColumnDefinition>(column: Column): UniqueColumn<Column>
  readonly options: typeof uniqueOptions
}

/** Marks a column as unique. */
export const unique: UniqueModifier = Object.assign(
  <Column extends AnyColumnDefinition>(column: Column): UniqueColumn<Column> =>
    mapColumn(column, {
      ...column.metadata,
      unique: true
    }) as UniqueColumn<Column>,
  { options: uniqueOptions }
)

const validateColumnValue = (column: AnyColumnDefinition, value: DdlExpression) => {
  if (!(Expression.TypeId in value)) return
  if (!column.metadata.nullable && value[Expression.TypeId].nullability === "always") {
    throw new TypeError("A NOT NULL column cannot compute NULL")
  }
  const db = column.metadata.dbType
  if (!("textSearchConfig" in db)) return
  const source = value[Expression.TypeId].dbType
  if ("textSearchConfig" in source && source.textSearchConfig !== db.textSearchConfig) {
    throw new TypeError("Mismatched text search configuration")
  }
}

const applyDefault = <Value extends DdlExpression>(value: Value, mode: "default" | "mysqlDefault") =>
  <Column extends AnyColumnDefinition>(
    column: Column["metadata"] extends { readonly identity: unknown } ? never :
      IsGenerated<Column> extends true ? never : CompatibleDdlExpression<Column, Value>
  ): HasDefaultColumn<Column, Value> => {
    if (column.metadata.identity) throw new Error("An identity column cannot have a default")
    if (column.metadata.generated) throw new Error("A generated column cannot have a default")
    validateDdlExpression(value, undefined, undefined, mode)
    validateColumnValue(column, value)
    return mapColumn(column, {
      ...column.metadata,
      hasDefault: true,
      defaultValue: value,
      generatedValue: undefined,
      identity: undefined
    }) as HasDefaultColumn<Column, Value>
  }

/** Marks a column as having a database default expression and therefore optional on insert. */
export const default_ = <Value extends DdlExpression>(
  value: Value & ValidDdlExpression<NoInfer<Value>, TableFieldMap, string, "default">
) => applyDefault<Value>(value, "default")

/** MySQL expression defaults may also refer to columns of the same row. */
export const mysqlDefault = <Value extends DdlExpression>(
  value: Value & ValidDdlExpression<NoInfer<Value>, TableFieldMap, string, "mysqlDefault">
) => applyDefault<Value>(value, "mysqlDefault")

/** Marks a column as generated by the database expression and omitted from insert/update. */
export const generated = <Value extends DdlExpression>(
  value: Value & ValidDdlExpression<NoInfer<Value>, TableFieldMap, string, "generated">
) =>
  <Column extends AnyColumnDefinition>(
    column: Column["metadata"] extends { readonly identity: unknown } ? never :
      HasDefault<Column> extends true ? never : CompatibleDdlExpression<Column, Value>
  ): GeneratedColumn<Column, Value> => {
    if (column.metadata.identity) throw new Error("An identity column cannot have a generated expression")
    if (column.metadata.hasDefault) throw new Error("A column with a default cannot have a generated expression")
    validateDdlExpression(value, undefined, undefined, "generated")
    validateColumnValue(column, value)
    return mapColumn(column, {
      ...column.metadata,
      generated: true,
      hasDefault: false,
      defaultValue: undefined,
      generatedValue: value,
      identity: undefined
    }) as GeneratedColumn<Column, Value>
  }

/** Preserves the exact SQL type used for DDL rendering. */
export const ddlType = <SqlType extends string>(sqlType: NonEmptyStringInput<SqlType> & PostgresTypeParameters<NoInfer<SqlType>>) => {
  validatePostgresType(sqlType)
  return <Column extends AnyColumnDefinition>(column: Column): DdlTypedColumn<Column> =>
    mapColumn(column, {
      ...column.metadata,
      ddlType: sqlType as SqlType
    }) as DdlTypedColumn<Column>
}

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
    column: ArrayInput<Column, Options> & PostgresParameters<Column[typeof ColumnTypeId]["dbType"]>
  ): ArrayColumn<Column, Options> => {
    const dbType = column.metadata.dbType
    assertPostgresParameters(dbType)
    if (column.metadata.identity || column.metadata.generated || column.metadata.defaultValue !== undefined) {
      throw new Error("Define the array before its default or generated expression. Arrays cannot be identity columns.")
    }
    if (column.metadata.references) throw new Error("Define the array before its foreign key")
    if (options?.nullableElements && "domainNotNull" in dbType && dbType.domainNotNull === true) {
      throw new Error("An array of a NOT NULL domain cannot contain null elements")
    }
    return remapColumnDefinition(column as AnyColumnDefinition, {
      schema: Schema.Array(options?.nullableElements ? Schema.NullOr(column.schema) : column.schema),
      metadata: {
        ...column.metadata,
        // A domain's scalar default is not a default for an array of that domain.
        hasDefault: false,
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
): <Column extends AnyColumnDefinition>(column: Column) => IndexedColumn<Column, Options>
export function index(arg: AnyColumnDefinition | ColumnIndexOptions): IndexedColumn<AnyColumnDefinition> | IndexPipe {
  if (isColumnDefinitionValue(arg)) {
    return mapColumn(arg, {
      ...arg.metadata,
      index: arg.metadata.index ?? {}
    })
  }
  const options = (arg ?? {}) as ColumnIndexOptions
  if (options.predicate !== undefined) validateDdlExpression(options.predicate, undefined, undefined, "predicate")
  return <Column extends AnyColumnDefinition>(
    column: Column
  ): IndexedColumn<Column> =>
    mapColumn(column, {
      ...column.metadata,
      index: options
    })
}

const identity = <Generation extends "always" | "byDefault">(generation: Generation) =>
  <Column extends AnyColumnDefinition>(
    column: Column["metadata"] extends {
      readonly nullable: false
      readonly hasDefault: false
      readonly generated: false
      readonly dbType: { readonly dialect: "standard" | "postgres"; readonly kind: typeof identityKinds[number] }
    } ? Column : never
  ): IdentityColumn<Column, Generation> => {
    const { dbType, nullable, hasDefault, generated } = column.metadata
    if (nullable) throw new Error("An identity column cannot be nullable")
    if (hasDefault || generated) throw new Error("Identity conflicts with a default or generated expression")
    if ((dbType.dialect !== "standard" && dbType.dialect !== "postgres") ||
      !identityKinds.some(kind => kind === dbType.kind)) {
      throw new Error("Identity requires a PostgreSQL integer column")
    }
    return mapColumn(column, {
      ...column.metadata,
      hasDefault: generation === "byDefault",
      generated: generation === "always",
      identity: { generation }
    }) as IdentityColumn<Column, Generation>
  }

/** Marks a column as `generated by default as identity`. */
export const identityByDefault = identity("byDefault")

/** Marks a column as `generated always as identity`. */
export const identityAlways = identity("always")

/**
 * Attaches a lazy foreign-key reference to another bound column.
 *
 * The underlying SQL key types must be compatible.
 */
type ForeignKeyPipe<Target extends AnyBoundColumn = AnyBoundColumn> = <Column extends AnyColumnDefinition>(
  column: CompatibleReference<Column, Target>
) => ReferencingColumn<Column, ColumnReference<Target>>

export function foreignKey<Target extends AnyBoundColumn>(
  target: () => Target
): <Column extends AnyColumnDefinition>(
  column: CompatibleReference<Column, Target>
) => ReferencingColumn<Column, { readonly target: () => Target }>
export function foreignKey<const Options extends ForeignKeyOptions<AnyBoundColumn>>(
  options: Options & NonEmptyOptionNameInput<Options> & ValidDeferral<Options>
): <Column extends AnyColumnDefinition>(
  column: CompatibleReference<Column, ReturnType<Options["target"]>>
) => ReferencingColumn<Column, Options>
export function foreignKey(arg: (() => AnyBoundColumn) | ForeignKeyOptions<AnyBoundColumn>): ForeignKeyPipe {
  if (typeof arg === "function") {
    const target = arg as () => AnyBoundColumn
    return <Column extends AnyColumnDefinition>(
      column: CompatibleReference<Column, AnyBoundColumn>
    ): ReferencingColumn<Column, ColumnReference<AnyBoundColumn>> =>
      mapColumn(column, {
        ...column.metadata,
        references: { target }
      }) as ReferencingColumn<Column, ColumnReference<AnyBoundColumn>>
  }
  const options = arg as ForeignKeyOptions<AnyBoundColumn>
  return <Column extends AnyColumnDefinition>(
    column: CompatibleReference<Column, ReturnType<typeof options.target>>
  ): ReferencingColumn<Column, typeof options> =>
    mapColumn(column, {
      ...column.metadata,
      references: options
    }) as ReferencingColumn<Column, typeof options>
}

export const references = <Target extends AnyBoundColumn>(target: () => Target) =>
  foreignKey(target)

/** Convenience alias for any column definition. */
export type Any = AnyColumnDefinition
/** Convenience alias for any bound column. */
export type AnyBound = BoundColumn<any, any, any, any, any, any, any, any, any, any, any, any>

export { default_ as default }
