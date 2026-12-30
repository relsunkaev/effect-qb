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
import type { PgType } from "./internal/routine.js"
import { typeIdentifier } from "../internal/datatypes/postgres-type.js"
import { validateIdentifier } from "./internal/schema-identifier.js"

type PostgresSpecificDatatypes = Pick<typeof postgresDatatypes, PostgresSpecificDatatypeKey>

type PostgresTypeNamespace = PostgresSpecificDatatypes & {
  readonly define: typeof define
  readonly array: typeof array
  readonly range: typeof range
  readonly multirange: typeof multirange
  readonly record: typeof record
  readonly domain: typeof domain
  readonly enum: <Kind extends string>(kind: NonEmptyStringInput<Kind>) => Expression.DbType.Enum<"postgres", Kind>
  readonly custom: <Kind extends string>(kind: NonEmptyStringInput<Kind>) => Expression.DbType.Base<"postgres", Kind>
  readonly driverValueMapping: <Db extends Expression.DbType.Any>(
    dbType: Db,
    mapping: Expression.DriverValueMapping
  ) => Db
}

const compatible = <Db extends PgType>(db: Db): Db => {
  if (db.dialect !== "postgres" && db.dialect !== "standard") throw new TypeError("Expected a PostgreSQL type")
  return db
}

const array = <Element extends PgType>(
  element: Element
): Expression.DbType.Array<"postgres", Element, `${Element["kind"]}[]`> => ({
  dialect: "postgres",
  kind: `${element.kind}[]`,
  element: compatible(element)
})

const range = <Kind extends string, Subtype extends PgType>(
  kind: NonEmptyStringInput<Kind>,
  subtype: Subtype
): Expression.DbType.Range<"postgres", Subtype, Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  subtype: compatible(subtype)
})

const multirange = <Kind extends string, Subtype extends PgType>(
  kind: NonEmptyStringInput<Kind>,
  subtype: Subtype
): Expression.DbType.Multirange<"postgres", Subtype, Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  subtype: compatible(subtype)
})

const record = <Kind extends string, Fields extends Record<string, PgType>>(
  kind: NonEmptyStringInput<Kind>,
  fields: Fields
): Expression.DbType.Composite<"postgres", Fields, Kind> => {
  for (const field of Object.values(fields)) compatible(field)
  return { dialect: "postgres", kind: kind as Kind, fields }
}

const domain = <Kind extends string, Base extends PgType>(
  kind: NonEmptyStringInput<Kind>,
  base: Base
): Expression.DbType.Domain<"postgres", Base, Kind> => ({
  dialect: "postgres",
  kind: kind as Kind,
  base: compatible(base)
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

const typeName = new RegExp(String.raw`^(${typeIdentifier})(?:\.(${typeIdentifier}))?$`)

/** Use a PostgreSQL type name, optionally schema-qualified, with SQL quoting as needed. */
const define = <const Name extends string, Codec extends Schema.Codec<unknown, unknown>>(options: {
  readonly name: NonEmptyStringInput<Name>
  readonly schema: Codec
  readonly extension?: string
  readonly driverValueMapping?: Expression.DriverValueMapping
}): DefinedType<Name, Codec> => {
  const parts = typeof options.name === "string" && typeName.exec(options.name)
  if (!parts) throw new TypeError("Expected a PostgreSQL type name or schema.type")
  for (const part of parts.slice(1)) {
    if (part !== undefined) validateIdentifier(part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part)
  }
  if (options.extension !== undefined) validateIdentifier(options.extension)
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
