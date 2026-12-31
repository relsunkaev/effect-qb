import {
  pickDatatypeConstructors,
  postgresSpecificDatatypeKeys,
  type PostgresSpecificDatatypeKey
} from "../internal/datatypes/matrix.js"
import type * as Expression from "../internal/scalar.js"
import type { NonEmptyStringInput } from "../internal/table-options.js"
import { postgresDatatypes } from "./datatypes/index.js"
import { array, checked, custom, define, domain, driverValueMapping, enum_, multirange, range, record } from "./type.js"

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

/** Postgres database-type constructors for casts and typed column references. */
export const type: PostgresTypeNamespace = {
  .../*#__PURE__*/ pickDatatypeConstructors(postgresDatatypes, postgresSpecificDatatypeKeys),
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
