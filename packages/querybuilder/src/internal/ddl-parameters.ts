import type { NumericOptions } from "./column.js"
import type { IntegerInRange, IntegerOrder } from "./literal-number.js"
import type { DbType } from "./scalar.js"

type Integer<N extends number, Low extends number, High extends number> =
  N & (IntegerInRange<NoInfer<N>, Low, High> extends true ? unknown : never)

export type Length<N extends number> = Integer<N, 0, 9007199254740991>
export type FractionalSeconds<N extends number> = Integer<N, 0, 6>
export type DecimalParameters<P extends number, S extends number> =
  | { readonly precision?: undefined; readonly scale?: undefined }
  | { readonly precision: Integer<P, 1, 9007199254740991>; readonly scale?: Integer<S, -9007199254740991, 9007199254740991> }

// DDL requirements stay separate from optional input bounds. Cast witnesses
// remain unqualified and SQLite ignores the DDL size arguments.
type Feature = "zeroLengthColumn" | "extendedColumnParameters" | "sqliteColumnParameters"
type Parameterized<Db, Requirement> = [Requirement] extends [never] ? Db : Db & {
  readonly __effect_qb_ddl_feature__: Requirement
}

type CharacterFeature<Kind, N extends number> = N extends unknown
  ? N extends 0 ? "zeroLengthColumn"
    : IntegerInRange<N, 1, 10485760> extends false ? "sqliteColumnParameters"
    : IntegerInRange<N, 1, Kind extends "char" ? 255 : 65535> extends false ? "extendedColumnParameters"
    : never
  : never

type DecimalFeature<P extends number, S extends number> = P extends unknown ? S extends unknown
  ? false extends IntegerInRange<P, 1, 1000> | IntegerInRange<S, -1000, 1000> ? "sqliteColumnParameters"
    : false extends IntegerInRange<P, 1, 65> | IntegerInRange<S, 0, 30> ? "extendedColumnParameters"
    : IntegerOrder<S, P> extends 1 ? "extendedColumnParameters" : never
  : never : never

const parameterized = <Db extends DbType.Any>(db: Db, feature: Feature | undefined) =>
  feature === undefined ? db : { ...db, __effect_qb_ddl_feature__: feature }

export const columnParameterFeature = (db: DbType.Any): Feature | undefined =>
  "__effect_qb_ddl_feature__" in db ? db.__effect_qb_ddl_feature__ as Feature : undefined

export type PostgresParameters<Db> = Db extends {
  readonly __effect_qb_ddl_feature__: infer F
} ? Extract<F, "sqliteColumnParameters" | "zeroLengthColumn"> extends never ? unknown : never : unknown

export const assertPostgresParameters = (db: DbType.Any): void => {
  const feature = columnParameterFeature(db)
  if (feature === "sqliteColumnParameters" || feature === "zeroLengthColumn") {
    throw new Error("Expected PostgreSQL-compatible type parameters")
  }
}

const integer = (name: string, value: number, low: number, high: number) => {
  if (!Number.isSafeInteger(value) || value < low || value > high) {
    throw new Error(`${name} must be an integer from ${low} to ${high}`)
  }
}

type Character<Db extends DbType.Any, N extends number> = Parameterized<Db, CharacterFeature<Db["kind"], N>> &
  (number extends N ? {} : { readonly inputLength: N })

type Decimal<Db extends DbType.Any, P extends number, S extends number> = Parameterized<Db, DecimalFeature<P, S>> &
  (number extends P ? {} : { readonly inputPrecision: P; readonly inputScale: S })

export const character = <Db extends DbType.Any, N extends number>(
  db: Db, length: N | undefined
): Character<Db, N> => {
  if (length !== undefined) integer("Column length", length, 0, Number.MAX_SAFE_INTEGER)
  const feature = length === undefined ? undefined : length === 0 ? "zeroLengthColumn"
    : length > 10485760 ? "sqliteColumnParameters"
    : length > (db.kind === "char" ? 255 : 65535) ? "extendedColumnParameters" : undefined
  return parameterized(length === undefined ? db : { ...db, inputLength: length }, feature) as Character<Db, N>
}

export const decimal = <Db extends DbType.Any, P extends number, S extends number>(
  db: Db, options?: { readonly precision?: P; readonly scale?: S }
): Decimal<Db, P, S> => {
  const precision = options?.precision
  const scale = options?.scale === undefined ? 0 : options.scale
  if (precision !== undefined) integer("Numeric precision", precision, 1, Number.MAX_SAFE_INTEGER)
  else if (options?.scale !== undefined) throw new Error("Numeric scale requires a precision")
  integer("Numeric scale", scale, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)
  const feature = precision === undefined ? undefined
    : precision > 1000 || Math.abs(scale) > 1000 ? "sqliteColumnParameters"
    : precision > 65 || scale > 30 || scale < 0 || scale > precision ? "extendedColumnParameters" : undefined
  return parameterized(precision === undefined ? db : { ...db, inputPrecision: precision, inputScale: scale }, feature) as Decimal<Db, P, S>
}

export const numericDdlType = (kind: string, options?: NumericOptions): string | undefined =>
  options?.precision === undefined ? undefined
    : options.scale === undefined ? `${kind}(${options.precision})` : `${kind}(${options.precision},${options.scale})`

export const temporalDdlType = (kind: string, precision?: number): string | undefined => {
  if (precision === undefined) return
  integer("Fractional second precision", precision, 0, 6)
  return `${kind}(${precision})`
}

// Pg.Column.ddlType accepts trusted, possibly extension-defined SQL. Check
// only known unqualified built-in modifiers, preserving user-defined names.
type Space = " " | "\n" | "\t" | "\r"
type Trim<T extends string> = T extends `${Space}${infer Rest}` ? Trim<Rest>
  : T extends `${infer Rest}${Space}` ? Trim<Rest> : T
type NoZeroes<T extends string> =
  T extends `0${infer Rest}` ? Rest extends "" ? "0" : NoZeroes<Rest> : T
type Signed<T extends string> = T extends `-${infer Rest}` ? `-${NoZeroes<Rest>}`
  : T extends `+${infer Rest}` ? NoZeroes<Rest> : NoZeroes<T>
type PgInteger<T extends string, Min extends number, Max extends number> =
  {} extends Record<T, never> ? true
  : Signed<Trim<T>> extends infer N extends `${bigint}` ? IntegerInRange<N, Min, Max> : false

type ValidModifier<Kind extends string, Args extends string> =
  Kind extends "varchar" | "char" | "character" | "character varying" | "bpchar" ? PgInteger<Args, 1, 10485760>
  : Kind extends "bit" | "varbit" | "bit varying" ? PgInteger<Args, 1, 83886080>
  : Kind extends "float" ? PgInteger<Args, 1, 53>
  : Kind extends "time" | "timestamp" | "timetz" | "timestamptz" | "interval" ? PgInteger<Args, 0, 6>
  : Kind extends "numeric" | "decimal" | "dec"
    ? Args extends `${infer P},${infer S}`
      ? PgInteger<P, 1, 1000> | PgInteger<S, -1000, 1000>
      : PgInteger<Args, 1, 1000>
  : true

type ValidPostgresType<Sql extends string> =
  Sql extends `${infer Kind}(${infer Args})${string}` ? ValidModifier<Lowercase<Trim<Kind>>, Args> : true

export type PostgresTypeParameters<Sql extends string> =
  false extends ValidPostgresType<Sql> ? never : unknown

export const validatePostgresType = (sql: string): void => {
  const match = /^\s*(varchar|char|character|character varying|bpchar|bit|varbit|bit varying|float|time|timestamp|timetz|timestamptz|interval|decimal|numeric|dec)\s*\(([^)]*)\)/i.exec(sql)
  if (!match) return
  const kind = match[1]!.toLowerCase()
  const args = match[2]!.split(",").map(part => /^[+-]?\d+$/.test(part.trim()) ? Number(part) : Number.NaN)
  const numeric = kind === "numeric" || kind === "decimal" || kind === "dec"
  if (args.length > (numeric ? 2 : 1)) throw new Error(`Too many ${kind} parameters`)
  if (numeric) {
    integer("Numeric precision", args[0]!, 1, 1000)
    if (args[1] !== undefined) integer("Numeric scale", args[1], -1000, 1000)
  } else if (kind.startsWith("time") || kind === "interval") {
    integer("Fractional second precision", args[0]!, 0, 6)
  } else {
    integer(`${kind} size`, args[0]!, 1, kind === "float" ? 53 : kind.includes("bit") ? 83886080 : 10485760)
  }
}
