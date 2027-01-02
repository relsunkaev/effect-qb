import { isDomain } from "../datatypes/guards.js"
import * as Ast from "../expression-ast.js"
import * as Scalar from "../scalar.js"
import type { ExpressionInput } from "./plan.js"
import type { SupportedDialect } from "./requirements.js"

// PostgreSQL accepts different units for date, time, interval and timestamp.
// The same lists drive compile-time and runtime validation.
const units = {
  calendar: [
    "century", "centuries", "cent", "c", "day", "days", "d", "decade", "decades", "decs",
    "epoch", "millennium", "millennia", "millenniums", "mil", "mils", "month", "months", "mon",
    "mons", "quarter", "qtr", "year", "years", "yr", "yrs", "y"
  ],
  date: ["dow", "doy", "isodow", "isoyear", "julian", "j", "jd", "week", "weeks", "w"],
  clock: [
    "epoch", "hour", "hours", "hr", "hrs", "h", "microseconds", "microsecond", "us", "usec",
    "usecs", "usecond", "useconds", "milliseconds", "millisecond", "ms", "msec", "msecs",
    "msecond", "mseconds", "minute", "minutes", "min", "mins", "m", "second", "seconds", "sec", "secs", "s"
  ],
  zone: ["timezone", "timezone_hour", "timezone_minute", "timezone_h", "timezone_m"]
} as const
const postgres = {
  date: ["calendar", "date"],
  time: ["clock"],
  timetz: ["clock", "zone"],
  timestamp: ["calendar", "date", "clock"],
  datetime: ["calendar", "date", "clock"],
  timestamptz: ["calendar", "date", "clock", "zone"],
  interval: ["calendar", "clock"]
} as const

type PgUnit<Kind extends keyof typeof postgres> = (typeof units)[(typeof postgres)[Kind][number]][number]

const mysql = [
  "microsecond", "second", "minute", "hour", "day", "week", "month", "quarter", "year",
  "second_microsecond", "minute_microsecond", "minute_second", "hour_microsecond", "hour_second",
  "hour_minute", "day_microsecond", "day_second", "day_minute", "day_hour", "year_month"
] as const

export const sqliteExtractFormats = {
  year: "%Y", month: "%m", day: "%d", hour: "%H", minute: "%M", second: "%S",
  doy: "%j", dow: "%w", epoch: "%s"
} as const

type KindOf<Db> = Db extends { readonly base: infer Base } ? KindOf<Base>
  : Db extends { readonly kind: infer Kind } ? Kind : never

type SourceKind<Value> = Value extends Scalar.Any ? KindOf<Scalar.DbTypeOf<Value>>
  : Value extends Date ? "timestamp" : Value extends string ? "text" : Value extends null ? "null" : "invalid"

type FieldOf<Value> = Value extends { readonly [Ast.TypeId]: Ast.LiteralNode<infer Field> } ? Field : Value

type Invalid<D extends SupportedDialect, F, Kind> = D extends "postgres"
  ? Kind extends keyof typeof postgres ? Exclude<F, PgUnit<Kind>>
    : Kind extends "null" ? Exclude<F, PgUnit<"timestamp">> : true
  : Kind extends "date" | "time" | "datetime" | "timestamp" | "null" | "text" | "char" | "varchar"
    ? Exclude<F, D extends "mysql" ? typeof mysql[number] : keyof typeof sqliteExtractFormats>
    : true

export type ExtractInput<D extends SupportedDialect, Args extends readonly ExpressionInput[]> =
  Args extends readonly [infer Field, infer Source]
    ? [FieldOf<Field>] extends [infer F extends string]
      ? [Invalid<D, Lowercase<F>, SourceKind<Source>>] extends [never] ? unknown : never
      : never
    : never

export const assertExtract = (dialect: SupportedDialect, field: Scalar.Any, source: Scalar.Any) => {
  const ast = (field as { readonly [Ast.TypeId]?: Ast.Any })[Ast.TypeId]
  if (ast?.kind !== "literal" || typeof ast.value !== "string") {
    throw new TypeError("EXTRACT requires a literal field name")
  }
  const unit = ast.value.toLowerCase()
  let db = source[Scalar.TypeId].dbType
  while (isDomain(db)) db = db.base
  const kind = db.kind
  if (dialect === "postgres") {
    const key = kind === "null" ? "timestamp" : kind
    if (Object.hasOwn(postgres, key) && postgres[key as keyof typeof postgres].some(group =>
      units[group].some(name => name === unit))) return
  } else if (["date", "time", "datetime", "timestamp", "null", "text", "char", "varchar"].includes(kind) &&
    (dialect === "mysql" ? mysql.some(name => name === unit) : Object.hasOwn(sqliteExtractFormats, unit))) return
  throw new TypeError(`Invalid ${dialect} EXTRACT field or source: ${unit} from ${kind}`)
}
