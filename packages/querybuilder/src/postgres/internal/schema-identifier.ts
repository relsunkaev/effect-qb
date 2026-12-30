import type * as Casing from "../../internal/casing.js"
import { quoteDoubleQuotedIdentifier } from "../../internal/dialect.js"

// PostgreSQL truncates identifiers at 63 bytes. Reject a lossy name before
// discovery, where two declarations could otherwise target the same object.
const encoder = /* @__PURE__ */ new TextEncoder()

const invalidIdentifier = () => new TypeError("PostgreSQL identifiers must contain 1–63 bytes and no NUL")

// At most three UTF-8 bytes per UTF-16 code unit. Avoid encoding short names on every render.
export const checkIdentifierLength = (name: string): string => {
  if (name.length > 21 && encoder.encode(name).length > 63) {
    throw invalidIdentifier()
  }
  return name
}

export const validateIdentifier = (name: string): string => {
  if (typeof name !== "string" || !name.length || name.includes("\0")) {
    throw invalidIdentifier()
  }
  return checkIdentifierLength(name)
}

// PostgreSQL 16 pg_get_keywords() excluding unreserved words. Keep the runtime
// and literal types in sync, including words like "select" that look unquoted.
const keywords = " all analyse analyze and any array as asc asymmetric authorization between bigint binary bit \
boolean both case cast char character check coalesce collate collation column concurrently \
constraint create cross current_catalog current_date current_role current_schema current_time \
current_timestamp current_user dec decimal default deferrable desc distinct do else end except \
exists extract false fetch float for foreign freeze from full grant greatest group grouping \
having ilike in initially inner inout int integer intersect interval into is isnull join \
json_array json_arrayagg json_object json_objectagg lateral leading least left like limit \
localtime localtimestamp national natural nchar none normalize not notnull null nullif numeric \
offset on only or order out outer overlaps overlay placing position precision primary real \
references returning right row select session_user setof similar smallint some substring \
symmetric system_user table tablesample then time timestamp to trailing treat trim true union \
unique user using values varchar variadic verbose when where window with xmlattributes \
xmlconcat xmlelement xmlexists xmlforest xmlnamespaces xmlparse xmlpi xmlroot xmlserialize \
xmltable "

export const renderIdentifier = (value: string): string =>
  /^[a-z_][a-z0-9_$]*$/.test(value) && !keywords.includes(` ${value} `)
    ? value
    : quoteDoubleQuotedIdentifier(value)

type LowerAlpha =
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "v"
  | "w"
  | "x"
  | "y"
  | "z"

type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
type SafeIdentifierStart = LowerAlpha | "_"
type SafeIdentifierRest = SafeIdentifierStart | Digit | "$"

export type EscapeIdentifier<Value extends string, Prefix extends string = ""> =
  Value extends `${infer Head}"${infer Tail}`
    ? EscapeIdentifier<Tail, `${Prefix}${Head}""`>
    : `${Prefix}${Value}`

type IsSafeIdentifierRest<Value extends string> =
  Value extends ""
    ? true
    : Value extends `${infer Head}${infer Tail}`
      ? Head extends SafeIdentifierRest
        ? IsSafeIdentifierRest<Tail>
        : false
      : false

type IsSafeIdentifier<Value extends string> =
  Value extends `${infer Head}${infer Tail}`
    ? Head extends SafeIdentifierStart
      ? IsSafeIdentifierRest<Tail>
      : false
    : false

// Each UTF-16 code unit needs at least one UTF-8 byte. Eight chunks suffice
// to prove overflow. Shorter Unicode names still require the runtime byte check.
type TooLong<Value extends string, Chunks extends string = ""> =
  Chunks extends "........" ? true
    : Value extends `${infer A}${infer B}${infer C}${infer D}${infer E}${infer F}${infer G}${infer H}${infer Tail}`
      ? TooLong<Tail, `${Chunks}.`>
      : false

type IsIdentifier<Value extends string> =
  Value extends "" | `${string}\0${string}` ? false
    : {} extends Record<Value, never> ? true
    : TooLong<Value> extends true ? false : true

export type IdentifierInput<Value extends string> =
  Value & (false extends IsIdentifier<NoInfer<Value>> ? never : unknown)

// Validate the name sent to PostgreSQL. A custom style may shorten a long
// logical name, while a built-in style can also expand a valid logical name.
export type LogicalIdentifier<C extends Casing.Settings, Kind extends Casing.Category, Value extends string> =
  Value & ([IdentifierInput<Casing.Name<C, Kind, NoInfer<Value>>>] extends [never] ? never : unknown)

// Match typeIdentifier in datatypes/postgres-type.ts. A quoted component can
// contain dots and doubled quotes. Check length after unescaping each component.
type QuotedTypePart<Rest extends string, Prefix extends string = ""> =
  Rest extends `${infer Text}"${infer Tail}`
    ? Tail extends `"${infer More}`
      ? TooLong<Prefix> extends true ? never : QuotedTypePart<More, `${Prefix}${Text}"`>
      : IsIdentifier<`${Prefix}${Text}`> extends true ? Tail : never
    : never

type TypeRemainder<Value extends string> =
  Value extends `"${infer Rest}` ? QuotedTypePart<Rest>
    : Value extends `${infer Head}.${infer Tail}`
      ? IsIdentifier<Head> extends true ? IsSafeIdentifier<Head> extends true ? `.${Tail}` : never : never
      : IsIdentifier<Value> extends true ? IsSafeIdentifier<Value> extends true ? "" : never : never

type IsTypeName<Value extends string> =
  Value extends unknown ? {} extends Record<Value, never> ? true
    : [TypeRemainder<Value>] extends [never] ? false
    : TypeRemainder<Value> extends "" ? true
    : TypeRemainder<Value> extends `.${infer Tail}`
      ? "" extends TypeRemainder<Tail> ? true : false
      : false
    : never

export type TypeNameInput<Value extends string> =
  Value & (false extends IsTypeName<NoInfer<Value>> ? never : unknown)

// A dynamic name (including a template like tenant_${string}) may need quoting
// only for some values. Compute the exact SQL spelling for finite literals.
export type RenderIdentifier<Value extends string> =
  Value extends unknown
    ? {} extends Record<Value, never> ? string
      : IsSafeIdentifier<Value> extends true
        ? typeof keywords extends `${string} ${Value} ${string}` ? `"${Value}"` : Value
        : `"${EscapeIdentifier<Value>}"`
    : never

export type Qualified<S extends string, Name extends string> =
  S extends "" ? Name : `${RenderIdentifier<S>}.${Name}`

/** Extension names are fixed SQL tokens. The installation schema is one raw identifier. */
export const qualify = <S extends string, Name extends string>(
  schema: IdentifierInput<S> | undefined,
  name: Name
): TypeNameInput<Qualified<S, Name>> =>
  (schema === undefined ? name : `${renderIdentifier(validateIdentifier(schema))}.${name}`) as TypeNameInput<Qualified<S, Name>>
