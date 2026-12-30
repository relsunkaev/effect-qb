import type { MatrixDialect, PortableDatatypeKind } from "./matrix.js"
import { postgresDdlAliases } from "./postgres-kind.js"

// CAST and DDL spellings belong to rendering. Importing a type family for
// comparisons or projection metadata should not initialize the SQL dictionaries.
const portableNames = {
  uuid: "uuid",
  text: "text",
  varchar: "varchar",
  char: "char",
  int: "int",
  integer: "integer",
  bigint: "bigint",
  numeric: "numeric",
  decimal: "decimal",
  real: "real",
  boolean: "boolean",
  date: "date",
  time: "time",
  datetime: "datetime",
  timestamp: "timestamp",
  json: "json",
  blob: "blob"
} as const

export const portableDatatypeDdlTypeByDialect = {
  standard: portableNames,
  postgres: { ...portableNames, ...postgresDdlAliases },
  mysql: { ...portableNames, uuid: "char(36)", varchar: "varchar(255)" },
  sqlite: { ...portableNames, uuid: "text", timestamp: "datetime" }
} as const satisfies Record<MatrixDialect, Record<PortableDatatypeKind, string>>

export const portableDatatypeCastTypeByDialect = {
  standard: portableDatatypeDdlTypeByDialect.standard,
  postgres: portableDatatypeDdlTypeByDialect.postgres,
  mysql: {
    ...portableDatatypeDdlTypeByDialect.mysql,
    uuid: "char(36)",
    text: "char",
    varchar: "char",
    char: "char",
    int: "signed",
    integer: "signed",
    bigint: "signed",
    numeric: "decimal",
    decimal: "decimal",
    boolean: "unsigned",
    datetime: "datetime",
    timestamp: "datetime",
    blob: "binary"
  },
  sqlite: {
    ...portableDatatypeDdlTypeByDialect.sqlite,
    uuid: "text",
    int: "integer",
    timestamp: "datetime"
  }
} as const satisfies Record<MatrixDialect, Record<PortableDatatypeKind, string>>

const hasOwn = <Key extends PropertyKey>(
  value: object,
  key: Key
): key is Key & keyof typeof value =>
  Object.prototype.hasOwnProperty.call(value, key)

export const renderPortableDatatypeDdlType = (
  dialect: string,
  kind: string
): string | undefined => {
  if (!hasOwn(portableDatatypeDdlTypeByDialect, dialect)) {
    return undefined
  }
  const byKind = portableDatatypeDdlTypeByDialect[dialect]
  return hasOwn(byKind, kind) ? byKind[kind] : undefined
}

export const renderPortableDatatypeCastType = (
  dialect: string,
  kind: string
): string | undefined => {
  if (!hasOwn(portableDatatypeCastTypeByDialect, dialect)) {
    return undefined
  }
  const byKind = portableDatatypeCastTypeByDialect[dialect]
  return hasOwn(byKind, kind) ? byKind[kind] : undefined
}
