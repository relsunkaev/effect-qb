import type * as Brand from "effect/Brand"
import { pipeArguments, type Pipeable } from "effect/Pipeable"
import type * as Schema from "effect/Schema"

import * as Expression from "./scalar.js"
import * as ExpressionAst from "./expression-ast.js"
import { withJsonPathAccess, type WithJsonPathAccess } from "./json/path-access.js"
import type { WithStoredJson } from "./json/storage.js"
import type * as Casing from "./casing.js"
import type * as SchemaExpression from "./schema-expression-value.js"

/** Symbol used to attach column-definition metadata. */
export const ColumnTypeId: unique symbol = Symbol.for("effect-qb/Column")
/** Symbol used to attach bound-column provenance. */
export const BoundColumnTypeId: unique symbol = Symbol.for("effect-qb/BoundColumn")

export type ColumnTypeId = typeof ColumnTypeId
export type BoundColumnTypeId = typeof BoundColumnTypeId

export type DdlExpression = Expression.Any | SchemaExpression.Any
export type DdlPredicate = Expression.BooleanExpression<"scalar"> | SchemaExpression.Any

/** Lazy reference to another bound column. */
export interface ColumnReference<Target = unknown> {
  readonly target: () => Target
  readonly strictActions?: boolean
  readonly name?: string
  readonly onUpdate?: "noAction" | "restrict" | "cascade" | "setNull" | "setDefault"
  readonly onDelete?: "noAction" | "restrict" | "cascade" | "setNull" | "setDefault"
  readonly deferrable?: boolean
  readonly initiallyDeferred?: boolean
}

/** Inline single-column index metadata. */
export interface ColumnIndexOptions {
  readonly name?: string
  readonly method?: string
  readonly include?: readonly string[]
  readonly predicate?: DdlExpression
  readonly order?: "asc" | "desc"
  readonly nulls?: "first" | "last"
  readonly operatorClass?: string
  readonly collation?: string
}

/** Inline single-column unique-constraint metadata. */
export interface ColumnUniqueOptions {
  readonly name?: string
  readonly nullsNotDistinct?: boolean
  readonly deferrable?: boolean
  readonly initiallyDeferred?: boolean
}

/** Inline single-column check, resolved once the table supplies a column name. */
export interface ColumnCheck {
  readonly source?: string
  readonly extension?: string
  readonly name: string | ((columnName: string) => string)
  readonly predicate: (column: AnyBoundColumn) => DdlPredicate
}

/** Complete static state tracked for a column definition. */
export interface ColumnState<
  Select,
  Insert,
  Update,
  Db extends Expression.DbType.Any,
  Nullable extends boolean,
  HasDefault extends boolean,
  Generated extends boolean,
  PrimaryKey extends boolean,
  Unique extends boolean,
  Ref,
  Dependencies extends Expression.BindingId = never
> {
  readonly select: Select
  readonly insert: Insert
  readonly update: Update
  readonly dbType: Db
  readonly nullable: Nullable
  readonly hasDefault: HasDefault
  readonly generated: Generated
  readonly primaryKey: PrimaryKey
  readonly unique: Unique
  readonly references: Ref
  readonly brand?: ColumnBrand
  readonly index?: ColumnIndexOptions
  readonly uniqueConstraint?: ColumnUniqueOptions
  readonly defaultValue?: DdlExpression
  readonly generatedValue?: DdlExpression
  readonly ddlType?: string
  readonly driverValueMapping?: Expression.DriverValueMapping
  readonly identity?: {
    readonly generation: "always" | "byDefault"
  }
  readonly enum?: {
    readonly name: string
    readonly schemaName?: string
    readonly values: readonly [string, ...string[]]
  }
  readonly dependencies?: Dependencies
}

/** Unbound column definition produced by the `Column` DSL. */
export interface ColumnDefinition<
  Select,
  Insert,
  Update,
  Db extends Expression.DbType.Any,
  Nullable extends boolean,
  HasDefault extends boolean,
  Generated extends boolean,
  PrimaryKey extends boolean,
  Unique extends boolean,
  Ref,
  Dependencies extends Expression.BindingId = never
> extends Pipeable, Expression.Scalar<
    Select,
    Db,
    Nullable extends true ? "maybe" : "never",
    Db["dialect"],
    "scalar",
    Dependencies
  > {
  readonly pipe: Pipeable["pipe"]
  readonly [ColumnTypeId]: ColumnState<
    Select,
    Insert,
    Update,
    Db,
    Nullable,
    HasDefault,
    Generated,
    PrimaryKey,
    Unique,
    Ref,
    Dependencies
  >
  readonly schema: Schema.Schema<NonNullable<Select>>
  readonly metadata: {
    readonly dbType: Db
    readonly nullable: Nullable
    readonly hasDefault: HasDefault
    readonly generated: Generated
    readonly primaryKey: PrimaryKey
    readonly unique: Unique
    readonly references: Ref
    readonly brand?: ColumnBrand
    readonly index?: ColumnIndexOptions
    readonly uniqueConstraint?: ColumnUniqueOptions
    readonly checks?: readonly ColumnCheck[]
    readonly defaultValue?: DdlExpression
    readonly generatedValue?: DdlExpression
    readonly ddlType?: string
    readonly driverValueMapping?: Expression.DriverValueMapping
    readonly identity?: {
      readonly generation: "always" | "byDefault"
    }
    readonly enum?: {
      readonly name: string
      readonly schemaName?: string
      readonly values: readonly [string, ...string[]]
    }
  }
}

type JsonColumnBase<Codec extends Schema.Top, Db extends Expression.DbType.Any> = ColumnDefinition<
  Schema.Schema.Type<Codec>,
  Schema.Schema.Type<Codec>,
  Schema.Schema.Type<Codec>,
  WithStoredJson<Db, Schema.Codec.Encoded<Codec>>,
  false, false, false, false, false, undefined
>

/** A JSON column with decoded values and paths into its encoded representation. */
export type JsonColumnDefinition<Codec extends Schema.Top, Db extends Expression.DbType.Any> =
  // Keep this alias nameable after the conditional path type resolves.
  JsonColumnBase<Codec, Db> & WithJsonPathAccess<JsonColumnBase<Codec, Db>>

/** Column definition bound to a concrete table and column name. */
export interface BoundColumn<
  Select,
  Insert,
  Update,
  Db extends Expression.DbType.Any,
  Nullable extends boolean,
  HasDefault extends boolean,
  Generated extends boolean,
  PrimaryKey extends boolean,
  Unique extends boolean,
  Ref,
  TableName extends string,
  ColumnName extends string,
  BaseTableName extends string = TableName,
  SchemaName extends string | undefined = string | undefined,
  Aliased extends boolean = string extends BaseTableName ? boolean : TableName extends BaseTableName ? false : true
> extends ColumnDefinition<
    Select,
    Insert,
    Update,
    Db,
    Nullable,
    HasDefault,
    Generated,
    PrimaryKey,
    Unique,
    Ref,
    TableName
  > {
  readonly [BoundColumnTypeId]: {
    readonly tableName: TableName
    readonly columnName: ColumnName
    readonly baseTableName: BaseTableName
    readonly schemaName?: SchemaName
    /** Only unaliased operands can use the direct schema check in JOIN. */
    readonly aliased?: Aliased
    readonly casing?: Casing.Options
  }
  readonly [Expression.TypeId]: Expression.State<
    Select,
    Db,
    Nullable extends true ? "maybe" : "never",
    Db["dialect"],
    "scalar",
    TableName
  >
  readonly [ExpressionAst.TypeId]: ExpressionAst.ColumnNode<TableName, ColumnName, SchemaName, BaseTableName>
}

/** Convenience alias for any column definition. */
export type AnyColumnDefinition = ColumnDefinition<
  any,
  any,
  any,
  Expression.DbType.Any,
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
  any,
  any
>
/** Convenience alias for any bound column. */
export type AnyBoundColumn = BoundColumn<
  any,
  any,
  any,
  Expression.DbType.Any,
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
  any,
  string,
  string,
  string
>

const ColumnProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  }
}

const attachPipe = <Value extends object>(value: Value): Value => {
  Object.defineProperty(value, "pipe", {
    configurable: true,
    writable: true,
    value: function(this: Value) {
      return pipeArguments(value, arguments)
    }
  })
  return value
}

/** Constructs a runtime column-definition object from schema and metadata. */
export const makeColumnDefinition = <
  Select,
  Db extends Expression.DbType.Any,
  Nullable extends boolean,
  HasDefault extends boolean,
  Generated extends boolean,
  PrimaryKey extends boolean,
  Unique extends boolean,
  Ref,
  Insert = Select,
  Update = Select,
  Dependencies extends Expression.BindingId = never
>(
  schema: Schema.Schema<NonNullable<Select>>,
  metadata: ColumnDefinition<
    Select,
    Insert,
    Update,
    Db,
    Nullable,
    HasDefault,
    Generated,
    PrimaryKey,
    Unique,
    Ref,
    Dependencies
  >["metadata"]
): WithJsonPathAccess<ColumnDefinition<
  Select,
  Insert,
  Update,
  Db,
  Nullable,
  HasDefault,
  Generated,
  PrimaryKey,
  Unique,
  Ref,
  Dependencies
>> => {
  const column = attachPipe(Object.create(ColumnProto))
  column.schema = schema
  column.metadata = metadata
  column[Expression.TypeId] = {
    runtime: undefined as Select,
    dbType: metadata.dbType,
    runtimeSchema: schema,
    driverValueMapping: metadata.driverValueMapping,
    nullability: (metadata.nullable ? "maybe" : "never") as Nullable extends true ? "maybe" : "never",
    dialect: metadata.dbType.dialect,
    kind: "scalar",
    dependencies: {}
  }
  column[ColumnTypeId] = {
    select: undefined as Select,
    insert: undefined as Insert,
    update: undefined as Update,
    dbType: metadata.dbType,
    nullable: metadata.nullable,
    hasDefault: metadata.hasDefault,
    generated: metadata.generated,
    primaryKey: metadata.primaryKey,
    unique: metadata.unique,
    references: metadata.references,
    defaultValue: metadata.defaultValue,
    generatedValue: metadata.generatedValue,
    ddlType: metadata.ddlType,
    driverValueMapping: metadata.driverValueMapping,
    identity: metadata.identity,
    enum: metadata.enum
  }
  return withJsonPathAccess(column)
}

export const remapColumnDefinition = <
  Select,
  Insert,
  Update,
  Db extends Expression.DbType.Any,
  Nullable extends boolean,
  HasDefault extends boolean,
  Generated extends boolean,
  PrimaryKey extends boolean,
  Unique extends boolean,
  Ref,
  Dependencies extends Expression.BindingId = never
>(
  column: ColumnDefinition<
    Select,
    Insert,
    Update,
    Db,
    Nullable,
    HasDefault,
    Generated,
    PrimaryKey,
    Unique,
    Ref,
    Dependencies
  >,
  options: {
    readonly schema?: Schema.Top
    readonly metadata?: ColumnDefinition<
      Select,
      Insert,
      Update,
      Db,
      Nullable,
      HasDefault,
      Generated,
      PrimaryKey,
      Unique,
      Ref,
      Dependencies
    >["metadata"]
  } = {}
): WithJsonPathAccess<ColumnDefinition<
  Select,
  Insert,
  Update,
  Db,
  Nullable,
  HasDefault,
  Generated,
  PrimaryKey,
  Unique,
  Ref,
  Dependencies
>> => {
  const schema = options.schema ?? column.schema
  const metadata = options.metadata ?? column.metadata
  const next = attachPipe(Object.create(ColumnProto))
  next.schema = schema
  next.metadata = metadata
  next[Expression.TypeId] = {
    ...column[Expression.TypeId],
    runtime: undefined as Select,
    dbType: metadata.dbType,
    runtimeSchema: schema,
    driverValueMapping: metadata.driverValueMapping,
    nullability: (metadata.nullable ? "maybe" : "never") as Nullable extends true ? "maybe" : "never",
    dialect: metadata.dbType.dialect
  }
  next[ColumnTypeId] = {
    ...column[ColumnTypeId],
    select: undefined as Select,
    insert: undefined as Insert,
    update: undefined as Update,
    dbType: metadata.dbType,
    nullable: metadata.nullable,
    hasDefault: metadata.hasDefault,
    generated: metadata.generated,
    primaryKey: metadata.primaryKey,
    unique: metadata.unique,
    references: metadata.references,
    defaultValue: metadata.defaultValue,
    generatedValue: metadata.generatedValue,
    ddlType: metadata.ddlType,
    driverValueMapping: metadata.driverValueMapping,
    identity: metadata.identity,
    enum: metadata.enum
  }
  if (ExpressionAst.TypeId in column) {
    next[ExpressionAst.TypeId] = (column as {
      readonly [ExpressionAst.TypeId]: ExpressionAst.Any
    })[ExpressionAst.TypeId]
  }
  if (BoundColumnTypeId in column) {
    next[BoundColumnTypeId] = (column as {
      readonly [BoundColumnTypeId]: {
        readonly tableName: string
        readonly columnName: string
        readonly baseTableName: string
        readonly schemaName?: string
        readonly casing?: Casing.Options
      }
    })[BoundColumnTypeId]
  }
  return withJsonPathAccess(next)
}

/** Attaches table/column provenance to an existing column definition. */
export const bindColumn = <
  TableName extends string,
  ColumnName extends string,
  BaseTableName extends string,
  SchemaName extends string | undefined,
  Column extends AnyColumnDefinition
>(
  tableName: TableName,
  columnName: ColumnName,
  column: Column,
  baseTableName: BaseTableName,
  schemaName?: SchemaName,
  casing?: Casing.Options
): BoundColumnFrom<Column, TableName, ColumnName, BaseTableName, SchemaName> => {
  const bound = attachPipe(Object.create(ColumnProto))
  // Effect 4 brands are type-only; BoundColumnFrom carries the provenance brand.
  bound.schema = column.schema
  bound.metadata = column.metadata
  bound[Expression.TypeId] = {
    runtime: undefined as SelectType<Column>,
    dbType: column.metadata.dbType,
    runtimeSchema: column.schema,
    driverValueMapping: column.metadata.driverValueMapping,
    nullability: (column.metadata.nullable ? "maybe" : "never") as IsNullable<Column> extends true ? "maybe" : "never",
    dialect: column.metadata.dbType.dialect,
    kind: "scalar",
    dependencies: {
      [tableName]: true
    }
  }
  bound[ExpressionAst.TypeId] = {
    kind: "column",
    tableName,
    baseTableName,
    columnName,
    schemaName,
    casing
  } satisfies ExpressionAst.ColumnNode<TableName, ColumnName>
  bound[ColumnTypeId] = column[ColumnTypeId]
  bound[BoundColumnTypeId] = {
    tableName,
    columnName,
    baseTableName,
    schemaName,
    casing
  }
  return withJsonPathAccess(bound) as BoundColumnFrom<Column, TableName, ColumnName, BaseTableName, SchemaName>
}

/** Extracts the internal state record for a column. */
export type ColumnStateOf<Column extends AnyColumnDefinition> = Column[typeof ColumnTypeId]
/** Extracts the read/select type of a column. */
export type SelectType<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["select"]
/** Extracts the insert type of a column. */
export type InsertType<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["insert"]
/** Extracts the update type of a column. */
export type UpdateType<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["update"]
/** Extracts whether a column is nullable. */
export type IsNullable<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["nullable"]
/** Extracts whether a column has a server-side default. */
export type HasDefault<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["hasDefault"]
/** Extracts whether a column is generated by the database. */
export type IsGenerated<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["generated"]
/** Extracts whether a column is part of a primary key. */
export type IsPrimaryKey<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["primaryKey"]
/** Extracts whether a column is unique. */
export type IsUnique<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["unique"]
/** Extracts a column's foreign-key reference metadata. */
export type ReferencesOf<Column extends AnyColumnDefinition> = ColumnStateOf<Column>["references"]
/** Extracts the non-null select type of a column. */
export type BaseSelectType<Column extends AnyColumnDefinition> = NonNullable<SelectType<Column>>

export type ColumnBrand = true | "qualified" | { readonly as: string | symbol }
type ExplicitIdentity = string | symbol

/** The ordinary brand follows the query alias. Opt-in keys belong to the original table. */
export type BrandIdentity<
  Brand,
  TableName extends string,
  ColumnName extends string,
  SchemaName extends string | undefined,
  BaseTableName extends string
> = [Brand] extends [true] ? `${TableName}.${ColumnName}` :
  [Brand] extends ["qualified"] ? `${SchemaName & string}.${BaseTableName}.${ColumnName}` :
  Brand extends { readonly as: infer Id extends ExplicitIdentity } ? Id : never

type ReferencedIdentity<Ref> = 0 extends 1 & Ref ? never :
  Ref extends { readonly target: () => { readonly metadata: { readonly keyBrand?: infer Id extends ExplicitIdentity } } }
    ? Id : never

export type IdentityOf<
  Column extends AnyColumnDefinition,
  TableName extends string,
  ColumnName extends string,
  SchemaName extends string | undefined,
  BaseTableName extends string
> = 0 extends 1 & Column ? never : Column["metadata"]["brand"] extends ColumnBrand
  ? BrandIdentity<Column["metadata"]["brand"], TableName, ColumnName, SchemaName, BaseTableName>
  : "keyBrand" extends keyof Column["metadata"] ? NonNullable<Column["metadata"]["keyBrand"]>
    : ReferencedIdentity<ReferencesOf<Column>>

// Effect brands use strings. A caller-owned unique symbol is itself a
// nominal property key, even for two symbols with the same description.
type KeyBrand<Id> = Id extends string ? Brand.Brand<Id> : { readonly [K in Id & symbol]: true }
export type BrandedValue<Value, Id> = 0 extends (1 & Value) ? Value : [Id] extends [never] ? Value :
  [Extract<Value, null | undefined>] extends [never] ? Value & KeyBrand<Id> :
    Exclude<Value, null | undefined> & KeyBrand<Id> | Extract<Value, null | undefined>

export type BrandState<Id> = [Id] extends [never] ? {} : {
  readonly metadata: { readonly keyBrand?: Id }
}

// JSON columns require a variant. Other columns can skip the structural
// comparison with a JSON expression each time they are rebound.
type BoundAccess<Db extends Expression.DbType.Any, Bound> =
  "variant" extends keyof Db ? WithJsonPathAccess<Bound> : Bound

/** Rebinds a generic column definition to a specific table and key. */
export type BoundColumnFrom<
  Column extends AnyColumnDefinition,
  TableName extends string,
  ColumnName extends string,
  BaseTableName extends string = TableName,
  SchemaName extends string | undefined = string | undefined,
  Id = IdentityOf<Column, TableName, ColumnName, SchemaName, BaseTableName>
> = BoundAccess<ColumnStateOf<Column>["dbType"], BoundColumn<
  BrandedValue<SelectType<Column>, Id>,
  BrandedValue<InsertType<Column>, Id>,
  BrandedValue<UpdateType<Column>, Id>,
  ColumnStateOf<Column>["dbType"],
  IsNullable<Column>,
  HasDefault<Column>,
  IsGenerated<Column>,
  IsPrimaryKey<Column>,
  IsUnique<Column>,
  ReferencesOf<Column>,
  TableName,
  ColumnName,
  BaseTableName,
  SchemaName
>> & PreserveChecks<Column> & BrandState<Column["metadata"]["brand"] extends true ? never : Id>

export type PreserveChecks<Column extends AnyColumnDefinition> =
  Column["metadata"] extends { readonly checks: infer Checks } ? { readonly metadata: { readonly checks: Checks } } : {}

/** Assert exact string equality for this column or its extracted JSON text. */
export const exactStringEquality = <C extends AnyColumnDefinition>(
  column: C & (C["metadata"]["dbType"] extends { readonly exactStringEquality: false } ? never
    : C["metadata"]["dbType"] extends Expression.DbType.Json<any, any> ? unknown
    : NonNullable<SelectType<C>> extends string ? unknown : never)
): C & {
  readonly [ColumnTypeId]: { readonly dbType: { readonly exactStringEquality: true } }
  readonly [Expression.TypeId]: { readonly dbType: { readonly exactStringEquality: true } }
  readonly metadata: { readonly dbType: { readonly exactStringEquality: true } }
} => {
  if (column.metadata.dbType.exactStringEquality === false) {
    throw new TypeError("The database type does not support exact string equality")
  }
  return remapColumnDefinition(column, {
    metadata: { ...column.metadata, dbType: { ...column.metadata.dbType, exactStringEquality: true } }
  }) as ReturnType<typeof exactStringEquality<C>>
}
