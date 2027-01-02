import type { WithColumnCodec } from "../internal/query/preserved-write.js"
import type { WithStoredJson } from "../internal/json/storage.js"
import * as Schema from "effect/Schema"

import * as BaseColumn from "../internal/column.js"
import * as Parameters from "../internal/ddl-parameters.js"
import { makeColumnDefinition, type AnyColumnDefinition, type ColumnDefinition, type JsonColumnDefinition } from "../internal/column-state.js"
import type * as Expression from "../internal/scalar.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { enrichDbType } from "../internal/datatypes/enrich.js"
import {
  lazySchema,
  bigIntStringSchema,
  decimalStringSchema,
  localDateStringSchema,
  localDateTimeStringSchema,
  localTimeStringSchema,
  type BigIntString,
  type DecimalString,
  type LocalDateString,
  type LocalDateTimeString,
  type LocalTimeString
} from "../internal/runtime/value.js"
import { standardDatatypes } from "./datatypes/index.js"

const primitive = <Type, Db extends Expression.DbType.Any>(
  schema: Schema.Schema<Type>,
  dbType: Db,
  precision?: number
): ColumnDefinition<Type, Type, Type, Db, false, false, false, false, false, undefined> =>
  makeColumnDefinition(schema as Schema.Schema<NonNullable<Type>>, {
    dbType,
    ddlType: Parameters.temporalDdlType(dbType.kind, precision),
    nullable: false,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    unique: false,
    references: undefined
  })

const boundedString = (length?: number): Schema.Schema<string> =>
  length === undefined
    ? Schema.String
    : Schema.String.check(Schema.isMaxLength(length))

const finiteNumber = /*#__PURE__*/ lazySchema(() => Schema.Number.check(Schema.isFinite()))

export const custom = <SchemaType extends Schema.Top, Db extends Expression.DbType.Any>(
  schema: SchemaType,
  dbType: Db
) =>
  makeColumnDefinition(schema as unknown as Schema.Schema<NonNullable<Schema.Schema.Type<SchemaType>>>, {
    dbType: enrichDbType(standardDatatypes, dbType) as WithColumnCodec<Db, SchemaType>,
    nullable: false,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    unique: false,
    references: undefined,
    ddlType: undefined,
    identity: undefined
  })

export const uuid = () => primitive(Schema.String.check(Schema.isUUID()), standardDatatypes.uuid())
export const text = () => primitive(Schema.String, standardDatatypes.text())
export const varchar = <const N extends number = number>(length?: Parameters.Length<N>) => {
  const dbType = Parameters.character(standardDatatypes.varchar(), length)
  return makeColumnDefinition(boundedString(length), {
    dbType,
    nullable: false,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    unique: false,
    references: undefined,
    ddlType: length === undefined ? undefined : `varchar(${length})`,
    identity: undefined
  })
}
export const char = <const N extends number = 1>(length?: Parameters.Length<N>) => {
  const dbType = Parameters.character(standardDatatypes.char(), length ?? (1 as N))
  return makeColumnDefinition(boundedString(length ?? 1), {
    dbType,
    nullable: false,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    unique: false,
    references: undefined,
    ddlType: `char(${length ?? 1})`,
    identity: undefined
  })
}
export const int = () => primitive(Schema.Int, standardDatatypes.int())
export const bigint = () => primitive(bigIntStringSchema(), standardDatatypes.bigint())
export const number = <const P extends number = number, const S extends number = 0>(
  options?: Parameters.DecimalParameters<P, S>
) =>
  makeColumnDefinition(decimalStringSchema(), {
    dbType: Parameters.decimal<ReturnType<typeof standardDatatypes.decimal>, P, S>(standardDatatypes.decimal(), options),
    nullable: false,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    unique: false,
    references: undefined,
    ddlType: Parameters.numericDdlType("decimal", options),
    identity: undefined
  })
export const real = () => primitive(finiteNumber(), standardDatatypes.real())
export const boolean = () => primitive(Schema.Boolean, standardDatatypes.boolean())
export const date = () => primitive(localDateStringSchema(), standardDatatypes.date())
export const time = <const P extends number = number>(precision?: Parameters.FractionalSeconds<P>) =>
  primitive(localTimeStringSchema(), standardDatatypes.time(), precision)
export const datetime = <const P extends number = number>(precision?: Parameters.FractionalSeconds<P>) =>
  primitive(localDateTimeStringSchema(), standardDatatypes.datetime(), precision)
export const timestamp = <const P extends number = number>(precision?: Parameters.FractionalSeconds<P>) =>
  primitive(localDateTimeStringSchema(), standardDatatypes.timestamp(), precision)
export const blob = () => primitive(Schema.Uint8Array, standardDatatypes.blob())
export const json = <SchemaType extends Schema.Top>(
  schema: SchemaType
): JsonColumnDefinition<SchemaType, Expression.DbType.Json<"standard", "json">> =>
  makeColumnDefinition(schema as unknown as Schema.Schema<NonNullable<Schema.Schema.Type<SchemaType>>>, {
    dbType: { ...standardDatatypes.json(), variant: "json" } as unknown as WithStoredJson<Expression.DbType.Json<"standard", "json">, Schema.Codec.Encoded<SchemaType>>,
    nullable: false,
    hasDefault: false,
    generated: false,
    primaryKey: false,
    unique: false,
    references: undefined,
    ddlType: undefined,
    identity: undefined
  })

export const nullable = BaseColumn.nullable
export const brand = BaseColumn.brand
export { exactStringEquality } from "../internal/column-state.js"
export const primaryKey = BaseColumn.primaryKey
type UniqueColumn<Column extends AnyColumnDefinition> = ReturnType<typeof BaseColumn.unique<Column>>

type StandardUniqueOptions = {
  readonly name?: string
  readonly nullsNotDistinct?: never
  readonly deferrable?: never
  readonly initiallyDeferred?: never
}

type NonEmptyOptionNameInput<Options> = Options extends { readonly name: infer Name extends string }
  ? NonEmptyStringInput<Name> extends never ? never : unknown
  : unknown

type UniqueModifier = {
  <Column extends AnyColumnDefinition>(column: Column): UniqueColumn<Column>
  readonly options: <const Options extends StandardUniqueOptions>(
    options: Options & NonEmptyOptionNameInput<Options>
  ) => ReturnType<typeof BaseColumn.unique.options<Options>>
}

export const unique = BaseColumn.unique as UniqueModifier
const default_ = BaseColumn.default_
export const generated = BaseColumn.generated
export const driverValueMapping = BaseColumn.driverValueMapping
export const references = BaseColumn.references
export const schema = BaseColumn.schema
export { default_ as default }

export type Any = BaseColumn.Any
export type AnyBound = BaseColumn.AnyBound

export { checkValue, strictInput, type CheckedValue, type StrictColumn } from "../internal/checked-input.js"
export type { StrictInput } from "../internal/field-input.js"
