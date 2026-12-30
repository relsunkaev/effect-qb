import type * as Expression from "../scalar.js"

// Portable DDL names that differ in PostgreSQL. The remaining spellings
// are accepted by PostgreSQL, even if pg_catalog uses a different name.
export const postgresDdlAliases = { datetime: "timestamp", blob: "bytea" } as const

const aliases: Readonly<Record<string, string>> = {
  ...postgresDdlAliases, int: "int4", integer: "int4", bigint: "int8", decimal: "numeric", real: "float4", boolean: "bool"
}

export const postgresKind = (db: Expression.DbType.Any) => {
  if (db.dialect !== "standard") return db.kind
  return Object.hasOwn(aliases, db.kind) ? aliases[db.kind]! : db.kind
}
