import * as Schema from "effect/Schema"
import type { DatatypeFamilySpec, DatatypeKindSpec, RuntimeOfTag } from "../internal/datatypes/shape.js"
import { runtimeSchemaForDbType } from "../internal/runtime/schema.js"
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
import { postgresDatatypes, postgresDatatypeFamilies, postgresDatatypeKinds } from "./datatypes/index.js"
import type { PgType } from "./internal/routine.js"
import { typeIdentifier } from "../internal/datatypes/postgres-type.js"
import { type IdentifierInput, type TypeNameInput, validateIdentifier } from "./internal/schema-identifier.js"

type PostgresSpecificDatatypes = Pick<typeof postgresDatatypes, PostgresSpecificDatatypeKey>

type PostgresTypeNamespace = PostgresSpecificDatatypes & {
  readonly define: typeof define
  readonly checked: typeof checked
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
export type DefinedType<Name extends string, Codec extends Schema.Codec<unknown, unknown>, Extension extends string = string> =
  DefinedTypeBase<Name, Codec> & (string extends Extension ? {} : { readonly extension: Extension })

export interface DefinedTypeBase<Name extends string, Codec extends Schema.Codec<unknown, unknown>>
  extends Expression.DbType.Base<"postgres", Name>, StoredJson<Codec["Encoded"]> {
  readonly codec: Codec
  readonly extension?: string
  readonly column: () => ColumnDefinition<
    Codec["Type"], Codec["Type"], Codec["Type"], this, false, false, false, false, false, undefined
  >
}

const typeName = new RegExp(String.raw`^(${typeIdentifier})(?:\.(${typeIdentifier}))?$`)

/** Use a PostgreSQL type name, optionally schema-qualified, with SQL quoting as needed. */
const define = <const Name extends string, Codec extends Schema.Codec<unknown, unknown>, const Extension extends string = string>(options: {
  readonly name: TypeNameInput<Name>
  readonly schema: Codec
  readonly extension?: IdentifierInput<Extension>
  readonly driverValueMapping?: Expression.DriverValueMapping
}): DefinedType<Name, Codec, Extension> => {
  const parts = typeof options.name === "string" && typeName.exec(options.name)
  if (!parts) throw new TypeError("Expected a PostgreSQL type name or schema.type")
  for (const part of parts.slice(1)) {
    if (part !== undefined) validateIdentifier(part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part)
  }
  if (options.extension !== undefined) validateIdentifier(options.extension)
  if (!Schema.isSchema(options.schema)) throw new TypeError("Expected a type codec")
  // The stored shape is a phantom on the witness so columns, casts and
  // routine results agree when PostgreSQL embeds a value in JSON.
  const witness = {
    dialect: "postgres",
    kind: options.name as Name,
    codec: options.schema,
    ...(options.extension === undefined ? {} : { extension: options.extension }),
    ...(options.driverValueMapping === undefined ? {} : { driverValueMapping: options.driverValueMapping }),
    column() { return customColumn(this.codec, this) }
  } as DefinedTypeBase<Name, Codec>
  return witness as DefinedType<Name, Codec, Extension>
}

type Storage = DatatypeKindSpec & DatatypeFamilySpec
type Families = typeof postgresDatatypeFamilies
type KnownKind = (typeof postgresDatatypeKinds)[keyof typeof postgresDatatypeKinds]
type FamilyMetadata<D extends Storage, F extends string = D["family"]> = F extends keyof Families
  ? { readonly compareGroup: Families[F]["compareGroup"] } & (F extends KnownKind["family"]
    ? { readonly runtime: Extract<KnownKind, { family: F }>["runtime"] } : {})
  : unknown

// The database stores the encoded side of the application codec. The
// driver's wire codec, if supplied, must decode to precisely that side.
type Implicit<D> = D extends { readonly implicitTargets: readonly string[] } ? D["implicitTargets"][number] : never
type Coherent<D extends Storage, Encoded, Wire> =
  [Encoded] extends [RuntimeOfTag<D["runtime"]>]
    ? [D, Implicit<D>] extends [FamilyMetadata<D>, D["castTargets"][number]]
      ? [Wire] extends [undefined] ? unknown
        : [Wire] extends [Schema.Codec<infer Stored, unknown>]
          ? [Stored, Encoded] extends [Encoded, Stored] ? unknown : never
          : never
      : never
    : never

export type CheckedType<
  Name extends string,
  Codec extends Schema.Codec<unknown, unknown>,
  Descriptor extends Storage,
  Extension extends string = string,
  Wire extends Schema.Codec<unknown, unknown> | undefined = Schema.Codec<unknown, unknown> | undefined
> = DefinedType<Name, Codec, Extension> & Pick<Descriptor, keyof Storage> & { readonly wire: Wire }

const wireMapping = (wire: Schema.Codec<unknown, unknown>, storedSchema?: Schema.Top): Expression.DriverValueMapping => {
  const validate = storedSchema ? Schema.is(storedSchema) : () => true
  const stored = (value: unknown) => {
    if (!validate(value)) throw new TypeError("Unexpected PostgreSQL stored value")
    return value
  }
  const decode = Schema.decodeUnknownSync(wire)
  const encode = Schema.encodeUnknownSync(wire)
  return {
    fromDriver: value => stored(decode(value)),
    toDriver: value => encode(stored(value))
  }
}

/** Carry declared SQL operations through casts, predicates and column selection.
 * A built-in witness such as Type.text() is also a valid storage contract. */
const checked = <
  const Name extends string, Codec extends Schema.Codec<unknown, unknown>, const Descriptor extends Storage,
  const Extension extends string = string, Wire extends Schema.Codec<unknown, unknown> | undefined = undefined
>(options: {
  readonly name: TypeNameInput<Name>
  readonly schema: Codec
  readonly extension?: IdentifierInput<Extension>
  readonly storage: Descriptor
  readonly wire?: Wire
} & NoInfer<Coherent<Descriptor, Codec["Encoded"], Wire>>): CheckedType<Name, Codec, Descriptor, Extension, Wire> => {
  const { name, schema, extension, wire, storage } = options
  if (wire !== undefined && !Schema.isSchema(wire)) throw new TypeError("Expected a wire codec")
  const { family, runtime, compareGroup, castTargets, implicitTargets = [], traits } = storage
  const known = Object.hasOwn(postgresDatatypeFamilies, family) ? postgresDatatypeFamilies[family as keyof Families] : undefined
  const kinds = Object.values(postgresDatatypeKinds).filter(kind => kind.family === family)
  const storedSchema = runtimeSchemaForDbType({ dialect: "postgres", kind: name, runtime })
  if (!family || !compareGroup || (!storedSchema && runtime !== "unknown") ||
      (known && compareGroup !== known.compareGroup) || (kinds.length && !kinds.some(kind => kind.runtime === runtime)) ||
      !implicitTargets.every(target => castTargets.includes(target))) throw new TypeError("Inconsistent PostgreSQL storage descriptor")
  const mapping = wire === undefined ? undefined : wireMapping(wire, storedSchema)
  return Object.assign(define<Name, Codec, Extension>({ name, schema, extension, driverValueMapping: mapping }), {
    family, runtime, compareGroup, castTargets, implicitTargets, traits, wire
  }) as CheckedType<Name, Codec, Descriptor, Extension, Wire>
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
  checked,
  driverValueMapping
}
