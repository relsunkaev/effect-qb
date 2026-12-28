import * as Schema from "effect/Schema"
import type * as Expression from "../internal/scalar.js"
import type { ColumnDefinition } from "../internal/column-state.js"
import type { StoredJson } from "../internal/json/storage.js"
import { custom as customColumn } from "./column.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import {
  pickDatatypeConstructors,
  postgresSpecificDatatypeKeys,
  type PostgresSpecificDatatypeKey
} from "../internal/datatypes/matrix.js"
import { postgresDatatypes } from "./datatypes/index.js"

type PostgresSpecificDatatypes = Pick<typeof postgresDatatypes, PostgresSpecificDatatypeKey>

type PostgresTypeNamespace = PostgresSpecificDatatypes & {
  readonly define: typeof define
  readonly array: <Element extends Expression.DbType.Any>(
    element: Element
  ) => Expression.DbType.Array<"postgres", Element, `${Element["kind"]}[]`>
  readonly range: <Kind extends string, Subtype extends Expression.DbType.Any>(
    kind: NonEmptyStringInput<Kind>,
    subtype: Subtype
  ) => Expression.DbType.Range<"postgres", Subtype, Kind>
  readonly multirange: <Kind extends string, Subtype extends Expression.DbType.Any>(
    kind: NonEmptyStringInput<Kind>,
    subtype: Subtype
  ) => Expression.DbType.Multirange<"postgres", Subtype, Kind>
  readonly record: <Kind extends string, Fields extends Record<string, Expression.DbType.Any>>(
    kind: NonEmptyStringInput<Kind>,
    fields: Fields
  ) => Expression.DbType.Composite<"postgres", Fields, Kind>
  readonly domain: <Kind extends string, Base extends Expression.DbType.Any>(
    kind: NonEmptyStringInput<Kind>,
    base: Base
  ) => Expression.DbType.Domain<"postgres", Base, Kind>
  readonly enum: <Kind extends string>(kind: NonEmptyStringInput<Kind>) => Expression.DbType.Enum<"postgres", Kind>
  readonly custom: <Kind extends string>(kind: NonEmptyStringInput<Kind>) => Expression.DbType.Base<"postgres", Kind>
  readonly driverValueMapping: <Db extends Expression.DbType.Any>(
    dbType: Db,
    mapping: Expression.DriverValueMapping
  ) => Db
}

const array = <Element extends Expression.DbType.Any>(
  element: Element
): Expression.DbType.Array<"postgres", Element, `${Element["kind"]}[]`> => ({
  dialect: "postgres",
  kind: `${element.kind}[]`,
  element
})

const range = <Kind extends string, Subtype extends Expression.DbType.Any>(
  kind: NonEmptyStringInput<Kind>,
  subtype: Subtype
): Expression.DbType.Range<"postgres", Subtype, Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  subtype
})

const multirange = <Kind extends string, Subtype extends Expression.DbType.Any>(
  kind: NonEmptyStringInput<Kind>,
  subtype: Subtype
): Expression.DbType.Multirange<"postgres", Subtype, Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  subtype
})

const record = <Kind extends string, Fields extends Record<string, Expression.DbType.Any>>(
  kind: NonEmptyStringInput<Kind>,
  fields: Fields
): Expression.DbType.Composite<"postgres", Fields, Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  fields
})

const domain = <Kind extends string, Base extends Expression.DbType.Any>(
  kind: NonEmptyStringInput<Kind>,
  base: Base
): Expression.DbType.Domain<"postgres", Base, Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  base
})

const enum_ = <Kind extends string>(
  kind: NonEmptyStringInput<Kind>
): Expression.DbType.Enum<"postgres", Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  variant: "enum"
})

const custom = <Kind extends string>(
  kind: NonEmptyStringInput<Kind>
): Expression.DbType.Base<"postgres", Kind> => ({
  dialect: "postgres",
  kind: kind as Kind
})

/** A PostgreSQL type witness with its own scalar codec and column constructor. */
export interface DefinedType<Name extends string, Codec extends Schema.Codec<unknown, unknown>>
  extends Expression.DbType.Base<"postgres", Name>, StoredJson<Codec["Encoded"]> {
  readonly codec: Codec
  readonly extension?: string
  readonly column: () => ColumnDefinition<
    Codec["Type"], Codec["Type"], Codec["Type"], this, false, false, false, false, false, undefined
  >
}

/** Use an unquoted type name, optionally qualified by its PostgreSQL schema. */
const define = <const Name extends string, Codec extends Schema.Codec<unknown, unknown>>(options: {
  readonly name: NonEmptyStringInput<Name>
  readonly schema: Codec
  readonly extension?: string
  readonly driverValueMapping?: Expression.DriverValueMapping
}): DefinedType<Name, Codec> => {
  if (typeof options.name !== "string" || !/^[a-z_][a-z0-9_$]*(?:\.[a-z_][a-z0-9_$]*)?$/.test(options.name)) {
    throw new TypeError("Expected a PostgreSQL type name or schema.type")
  }
  if (options.extension !== undefined && (typeof options.extension !== "string" ||
    options.extension.length === 0 || options.extension.includes("\0"))) {
    throw new TypeError("Expected a PostgreSQL extension name")
  }
  if (!Schema.isSchema(options.schema)) throw new TypeError("Expected a type codec")
  // The stored shape is a phantom on the witness so columns, casts and
  // routine results agree when PostgreSQL embeds a value in JSON.
  return {
    dialect: "postgres",
    kind: options.name as Name,
    codec: options.schema,
    ...(options.extension === undefined ? {} : { extension: options.extension }),
    ...(options.driverValueMapping === undefined ? {} : { driverValueMapping: options.driverValueMapping }),
    column() { return customColumn(this.codec, this) }
  } as DefinedType<Name, Codec>
}

const driverValueMapping = <Db extends Expression.DbType.Any>(
  dbType: Db,
  mapping: Expression.DriverValueMapping
): Db => ({
  ...dbType,
  driverValueMapping: mapping
})

/** Postgres database-type constructors for casts and typed column references. */
export const type: PostgresTypeNamespace = {
  ...pickDatatypeConstructors(postgresDatatypes, postgresSpecificDatatypeKeys),
  array,
  range,
  multirange,
  record,
  domain,
  enum: enum_,
  custom,
  define,
  driverValueMapping
}
