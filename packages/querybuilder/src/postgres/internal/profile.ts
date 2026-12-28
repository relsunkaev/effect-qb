import type { QueryDialectProfile } from "../../internal/query/literal.js"
import type * as Expression from "../../internal/scalar.js"
import { postgresDatatypes } from "../datatypes/index.js"

/** Shared PostgreSQL witnesses for building literals without loading the full DSL. */
export type Dialect = "postgres"
export type TextDb = ReturnType<typeof postgresDatatypes.text>
export type NumericDb = ReturnType<typeof postgresDatatypes.float8>
export type BoolDb = ReturnType<typeof postgresDatatypes.boolean>
export type TimestampDb = ReturnType<typeof postgresDatatypes.timestamp>
export type NullDb = Expression.DbType.Base<"postgres", "null"> & {
  readonly family: "null"
  readonly runtime: "unknown"
  readonly compareGroup: "null"
  readonly traits: {}
}
export type TypeWitnesses = typeof postgresDatatypes

export const profile: QueryDialectProfile<Dialect, TextDb, NumericDb, BoolDb, TimestampDb, NullDb, TypeWitnesses> = {
  dialect: "postgres",
  textDb: postgresDatatypes.text() as TextDb,
  numericDb: postgresDatatypes.float8() as NumericDb,
  boolDb: postgresDatatypes.boolean() as BoolDb,
  timestampDb: postgresDatatypes.timestamp() as TimestampDb,
  nullDb: {
    dialect: "postgres",
    kind: "null",
    family: "null",
    runtime: "unknown",
    compareGroup: "null",
    traits: {}
  } as NullDb,
  type: postgresDatatypes
}
