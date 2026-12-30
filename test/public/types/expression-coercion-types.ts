import * as Schema from "effect/Schema"
import { Cast, Column, Fragment, Query as Q, Scalar, Table, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("items", {
  id: Column.int(), label: Column.text(), enabled: Column.boolean(), price: Column.real(),
  note: Column.text().pipe(Column.nullable),
  maybeNumber: Pg.Column.jsonb(Schema.Number).pipe(Column.nullable),
  nullableToken: Pg.Column.jsonb(Schema.NullOr(Schema.Number)),
  doc: Pg.Column.jsonb(Schema.Struct({
    maybeCount: Schema.optionalKey(Schema.Number), nullableFlag: Schema.NullOr(Schema.Boolean),
    info: Schema.Struct({ count: Schema.Number, enabled: Schema.Boolean }),
    encoded: Schema.NumberFromString
  }))
})
const pg = Pg.Renderer.make()
const mysql = My.Renderer.make()

// Both public casts use the native pair matrix and the stored JSON token.
Q.cast(items.doc.info.count, Pg.Type.float8())
Q.cast(items.doc.info.enabled, Pg.Type.bool())
Cast.to(items.doc.info.count, Pg.Type.float8())
Cast.to(items.maybeNumber, Pg.Type.float8())
Q.cast(items.doc.maybeCount, Pg.Type.float8())
// @ts-expect-error JSON null cannot be converted, unlike SQL NULL
Q.cast(items.nullableToken, Pg.Type.float8())
// @ts-expect-error boolean conversion also rejects a stored JSON null token
Cast.to(items.doc.nullableFlag, Pg.Type.bool())
// @ts-expect-error object paths cannot be converted to double precision
Q.cast(items.doc.info, Pg.Type.float8())
// @ts-expect-error the decoded number is stored as a JSON string
Q.cast(items.doc.encoded, Pg.Type.float8())
// @ts-expect-error PostgreSQL has no boolean to float8 cast
Q.cast(true, Pg.Type.float8())
Q.cast(Q.column("ints", Pg.Type.array(Pg.Type.int4())), Pg.Type.array(Pg.Type.float8()))
// @ts-expect-error the unavailable scalar conversion also rules out an array cast
Q.cast(Q.column("flags", Pg.Type.array(Pg.Type.bool())), Pg.Type.array(Pg.Type.float8()))
// @ts-expect-error MySQL tinyint is a column type, not a CAST target
Q.cast(1, My.Type.tinyint())

const integer = Q.cast(1, Pg.Type.int4())
const native = Q.column("x", Pg.Type.int4(), true)
const dynamic = Q.column("x", Pg.Type.int4(), Math.random() < 0.5)
const mayBeNull: Scalar.RuntimeOf<typeof native> = null
const dynamicFlag: "maybe" = dynamic[Scalar.TypeId].nullability
const nativeFragment = Fragment.expression({
  dbType: Pg.Type.int4(), schema: Schema.Number, nullability: "never"
})`${Q.literal(1)}`
const portableFragment = Fragment.expression({
  dbType: Type.int(), schema: Schema.Number, nullability: "never"
})`${integer}`
pg.render(Q.select({ integer, nativeFragment, portableFragment }))
mysql.render(Q.select({ n: Q.cast(1, Type.int()) }))
// @ts-expect-error the target alone requires PostgreSQL
mysql.render(Q.select({ integer }))
// @ts-expect-error a portable target does not erase the operand dialect
mysql.render(Q.select({ n: Cast.to(portableFragment, Type.text()) }))
// @ts-expect-error a free column retains its descriptor dialect
mysql.render(Q.select({ native }))
// @ts-expect-error portable interpolation does not erase a native result descriptor
mysql.render(Q.select({ nativeFragment }))
// @ts-expect-error portable result descriptor does not erase a native interpolation
mysql.render(Q.select({ portableFragment }))

const joined = Q.concat("prefix", items.note, "suffix")
const nullable: "maybe" = joined[Scalar.TypeId].nullability
// @ts-expect-error only strings and string-valued expressions are supported
Q.concat("prefix", 1)
// @ts-expect-error no boolean literal interpolation
My.Function.concat("prefix", false)
// @ts-expect-error no numeric expression interpolation
Pg.Function.concat("prefix", items.id)

const branch = Q.case().when(items.enabled, null).when(items.enabled, items.id).else(0.5)
const promoted: "real" = branch[Scalar.TypeId].dbType.kind
const fallback = Q.match(items.id).when(0, items.id).when(1, null).else(items.price)
const result: "real" = fallback[Scalar.TypeId].dbType.kind
const nullableResult: "maybe" = fallback[Scalar.TypeId].nullability
// @ts-expect-error boolean and integer have no common SQL type
Q.case().when(items.enabled, items.id).else(items.enabled)
// @ts-expect-error NULL does not erase the preceding non-null branch
Q.case().when(items.enabled, items.id).when(items.enabled, null).else(items.label)
// @ts-expect-error check every THEN expression
Q.case().when(items.enabled, items.id).when(items.enabled, items.label)
// @ts-expect-error MATCH validates fallback values
Q.match(items.id).when(1, items.id).else(items.enabled)
// @ts-expect-error MATCH validates every THEN expression
Q.match(items.id).when(1, items.id).when(2, items.label)
// @ts-expect-error incompatible explicit collations
Q.case().when(items.enabled, Q.collate(items.label, "C")).else(Q.collate(items.label, "POSIX"))

const types = Pg.Schema.make("state")
const a = types.enum("a", ["open", "closed"])
const b = types.enum("b", ["open", "closed"])
const other = Pg.Schema.make("other").enum("a", ["open", "closed"])
const fields = types.table("fields", {
  a: a.column(), b: b.column(), c: other.column(),
  ints: Column.int().pipe(Pg.Column.array()), strings: Column.text().pipe(Pg.Column.array())
})
Q.coalesce(null, fields.a, fields.a)
Sq.Function.coalesce(Q.cast(null, Sq.Type.double()), 1)
// @ts-expect-error SQLite may return a text value that the numeric decoder cannot read
Sq.Function.coalesce(Q.cast(null, Sq.Type.double()), "a")
// @ts-expect-error booleans and numbers share storage but need distinct decoders
Sq.Function.coalesce(Q.cast(1, Sq.Type.double()), true)
Q.coalesce(fields.ints, Q.column("other", Pg.Type.array(Pg.Type.float8())))
// @ts-expect-error COALESCE needs compatible element types
Q.coalesce(fields.ints, null, fields.strings)
// @ts-expect-error qualified enum identity is independent of labels
Q.coalesce(fields.a, fields.b)
// @ts-expect-error same enum name, different schema
Q.coalesce(fields.a, fields.c)
// @ts-expect-error nested enum element identity is retained
Q.coalesce(Q.column("a", Pg.Type.array(a.type())), Q.column("b", Pg.Type.array(b.type())))
// @ts-expect-error incompatible SQL types cannot form a common result
Q.coalesce(Q.column("id", Type.uuid()), items.label)

for (const op of [Q.add, Q.subtract, Q.multiply]) {
  const lhs: "real" = op(0.5, items.id)[Scalar.TypeId].dbType.kind
  const rhs: "real" = op(items.id, 0.5)[Scalar.TypeId].dbType.kind
  const wrapped: "real" = op(Q.literal(0.5), items.id)[Scalar.TypeId].dbType.kind
  const exact: "int" = op(2, items.id)[Scalar.TypeId].dbType.kind
  const expression: "real" = op(items.id, items.price)[Scalar.TypeId].dbType.kind
}

// Native behavior is still available. Checked mode rejects known losses.
const checked = { checked: true } as const
const dynamicNumber: number = Math.random()
Cast.checked(32767, Pg.Type.int2())
Cast.checked(dynamicNumber, Type.int())
Cast.checked(dynamicNumber, Pg.Type.float4())
Cast.checked(0.125, Pg.Type.float4())
Cast.checked(-0.75, Pg.Type.float4())
Cast.checked(16777218, Pg.Type.float4())
// @ts-expect-error 1/10 does not have a finite binary representation
Cast.checked(0.1, Pg.Type.float4())
// @ts-expect-error the nearest single-precision float is 16,777,216
Cast.checked(Q.literal(16777217), Pg.Type.float4())
Cast.to(0.5, Type.int())
Pg.Function.divide(1, 0)
Pg.Function.divide(1, 2, checked)
My.Function.modulo(1, dynamicNumber, checked)
Sq.Function.divide(1, 0.5, checked)
const nativeNull: "always" = Sq.Function.modulo(1, 0.5)[Scalar.TypeId].nullability
const nativeZero: "always" = My.Function.divide(1, Q.literal(0))[Scalar.TypeId].nullability
// @ts-expect-error known fractional conversion
Cast.checked(0.5, Type.int())
// @ts-expect-error checked wrapped integer literal exceeds int2
Cast.checked(Q.literal(32768), Pg.Type.int2())
// @ts-expect-error checked PostgreSQL division by zero
Pg.Function.divide(1, 0, checked)
// @ts-expect-error checked PostgreSQL remainder by zero
Pg.Function.modulo(1, 0, checked)
// @ts-expect-error checked MySQL division by a wrapped zero
My.Function.divide(1, Q.literal(0), checked)
// @ts-expect-error checked SQLite remainder truncates the divisor before use
Sq.Function.modulo(1, 0.5, checked)
// @ts-expect-error checked SQLite division by zero
Sq.Function.divide(1, 0, checked)

// A typed NULL is different from an untyped NULL. The database converts int8
// to float8 even when the floating branch never supplies a non-null value.
const big = Q.cast(2, Pg.Type.int8())
const typedNull = Q.cast(null, Pg.Type.float8())
const selection = Q.select({
  chosen: Q.case().when(Q.eq(1, 1), big).else(typedNull),
  coalesced: Q.coalesce(typedNull, big)
})
declare const row: Q.ResultRow<typeof selection>
const decodedFloat: number | null = row.chosen
const nonNullableFloat: number = row.coalesced
// @ts-expect-error the old int8 decoder no longer describes a float8 result
const staleInt8: Scalar.BigIntString = row.coalesced
