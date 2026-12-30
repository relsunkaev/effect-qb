import * as Schema from "effect/Schema"

import { Cast, Column, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Geo from "effect-qb/postgres/postgis"
import * as Vector from "effect-qb/postgres/vector"

const rows = Table.make("items", { count: Column.int() })
const query = Query.select({ count: rows.count }).pipe(Query.from(rows))
declare const dynamic: number
declare const dynamicInteger: number & { readonly _tag: "Integer" }
declare const text: string
declare const maybeLarge: 1 | 16001

Pg.Function.percentileCont(0, rows.count)
Pg.Function.percentileCont(1, rows.count)
Pg.Function.percentileCont(0.75, rows.count)
Pg.Function.percentileCont(1e-10, rows.count)
Pg.Function.percentileCont(dynamic, rows.count)
// @ts-expect-error percentiles cannot be negative, even in exponential notation
Pg.Function.percentileCont(-1e-10, rows.count)
// @ts-expect-error the upper endpoint is inclusive
Pg.Function.percentileCont(1.001, rows.count)
// @ts-expect-error each possible percentile must fit
Pg.Function.percentileCont(maybeLarge, rows.count)

Pg.Function.modulo(-2147483648, 2147483647)
declare const maybeOverflow: typeof rows.count | 2147483648
// @ts-expect-error an expression alternative cannot hide a raw int4 overflow
Pg.Function.modulo(maybeOverflow, 2)
Pg.Function.modulo(Cast.to(2147483648, Type.numeric()), 2)
Pg.Function.round(rows.count, -2147483648)
Pg.Function.round(rows.count, dynamic)
// @ts-expect-error raw modulo values use int4
Pg.Function.modulo(2147483648, 2)
// @ts-expect-error the right operand uses the same int4 rule
Pg.Function.modulo(1, -2147483649)
// @ts-expect-error round scale must be an integer
Pg.Function.round(rows.count, 2.5)
// @ts-expect-error round scale uses int4
Pg.Function.round(rows.count, 2147483648)

Vector.column(1)
Vector.column(16000)
Vector.column(dynamic)
Vector.column(dynamicInteger)
// @ts-expect-error pgvector's maximum dimension is 16000
Vector.column(16001)
// @ts-expect-error a union must not hide an oversized dimension
Vector.column(maybeLarge)
Geo.geometry.point(500000, 4200000, 32633)
Geo.geography.point(180, -90)
Geo.geography.point(-180, 90)
Geo.geography.point(179.999, -89.999)
Geo.geography.point(dynamic, -1e-8)
// @ts-expect-error longitude exceeds WGS84 limits
Geo.geography.point(181, 0)
// @ts-expect-error latitude exceeds WGS84 limits
Geo.geography.point(0, -90.0001)
// @ts-expect-error large exponents are outside both limits
Geo.geography.point(-1e25, 0)

const longest = "123456789012345678901234567890123456789012345678901234567890123"
const tooLong = `${longest}4` as const
const tenant = Pg.Schema.make("tenant")
Pg.View.make(longest, query)
Pg.Schema.make(`s_${text}`).sequence("n")
Pg.Schema.make('schema.with"dots').view("a.view", query)
Pg.Function.define({ name: text, parameters: [], returns: Type.int() })
// @ts-expect-error PostgreSQL truncates ASCII identifiers longer than 63 bytes
Pg.View.make(tooLong, query)
// @ts-expect-error raw schema components reject NUL
Pg.Schema.make("bad\0name").sequence("s")
// @ts-expect-error SQL views require a valid schema
Pg.View.fromSql({ name: "f", sql: "select 1", schemaName: "bad\0", dependencies: [], materialized: false })
// @ts-expect-error a table name cannot contain NUL
tenant.table("bad\0name", { id: Column.int() })
// @ts-expect-error physical column identifiers share the PostgreSQL byte limit
tenant.table("columns", { [tooLong]: Column.int() })
// @ts-expect-error column names cannot contain NUL
tenant.table("columns", { "bad\0name": Column.int() })
// @ts-expect-error attaching an existing table also checks its columns
tenant.withSchema(Table.make("columns", { [tooLong]: Column.int() }))
// @ts-expect-error attaching a schema also checks the original table identifier
tenant.withSchema(Table.make(tooLong, { id: Column.int() }))
tenant.withCasing({ columns: name => name.slice(0, 12) }).table("columns", { [tooLong]: Column.int() })
// @ts-expect-error domain names cannot be truncated
tenant.domain(tooLong, Column.int())
// @ts-expect-error installed extensions need valid schema names
Vector.make(tooLong)
// @ts-expect-error routine schema names cannot contain NUL
Pg.Function.define({ name: "f", schema: "bad\0", parameters: [], returns: Type.int() })

const operands = { left: Type.int(), right: Type.int(), result: Type.int() }
Pg.Operator.binary({ ...operands, operator: text })
Pg.Operator.binary({ ...operands, operator: "+" })
Pg.Operator.binary({ ...operands, operator: "@-" })
// @ts-expect-error word tokens are not PostgreSQL operators
Pg.Operator.binary({ ...operands, operator: "bad" })
// @ts-expect-error comment delimiters are invalid inside an operator
Pg.Operator.binary({ ...operands, operator: "+/*!" })
// @ts-expect-error this token cannot end with a sign
Pg.Operator.binary({ ...operands, operator: "=+" })

Pg.Type.define({ name: text, schema: Schema.String })
Pg.Type.define({ name: '"a.""schema"."one.two"', schema: Schema.String })
Pg.Type.define({ name: `"${longest}"."${longest}"`, schema: Schema.String })
Pg.Type.define({ name: "app.token$1", schema: Schema.String })
// @ts-expect-error raw identifiers with spaces require SQL quoting
Pg.Type.define({ name: "bad name", schema: Schema.String })
// @ts-expect-error only one optional schema component
Pg.Type.define({ name: "a.b.c", schema: Schema.String })
// @ts-expect-error an unclosed quoted component is invalid
Pg.Type.define({ name: 'a."b', schema: Schema.String })
// @ts-expect-error empty quoted names are invalid
Pg.Type.define({ name: 'a.""', schema: Schema.String })
// @ts-expect-error validate each component after unescaping
Pg.Type.define({ name: `"${tooLong}".valid`, schema: Schema.String })

const state = tenant.enum("state", ["on", "off"])
const enumKind: "tenant.state" = state.type().kind
const labels: readonly ["on", "off"] = state.values
Pg.enum("state", [text, "on", text])
declare const choice: "on" | "off"
Pg.enum("state", [choice, "on"])
// @ts-expect-error identical labels in one tuple cannot be represented by an enum
tenant.enum("state", ["on", "on"])
// @ts-expect-error detect duplicates separated by a dynamic label
Pg.enum("state", ["on", text, "on"], "tenant")
// @ts-expect-error identical labels do not make two enum identities interchangeable
const wrongKind: "other.state" = enumKind

declare const options: Pg.SequenceOptions
declare const decimal: `${bigint}`
tenant.sequence("dynamic", options)
const forwardOptions = <Options extends Pg.SequenceOptions>(o: Options) => Pg.sequence("counter", o)
forwardOptions({ cache: dynamic })
Pg.sequence("counter", { min: dynamic, increment: decimal })
Pg.sequence("counter", { start: dynamicInteger })
Pg.sequence("counter", { min: 0, max: 1, start: "-0" })
const extraFields = { increment: 1, other: true }
Pg.sequence("counter", extraFields)
// @ts-expect-error fresh options literals cannot contain misspelled properties
Pg.sequence("counter", { increment: 1, cach: 8 })
// @ts-expect-error negative zero is the same bound as zero
Pg.sequence("counter", { min: "-0", max: 0 })
Pg.sequence("counter", "app", { increment: -2, start: -1 })
Pg.sequence("counter", { dataType: "smallint", min: -32768, max: 32767, start: -32768 })
Pg.sequence("counter", { min: -9223372036854775808n, max: "9223372036854775807", start: 0n })
// @ts-expect-error zero increment
tenant.sequence("counter", { increment: 0 })
// @ts-expect-error non-decimal notation
Pg.sequence("counter", { increment: "0x10" })
// @ts-expect-error cache must be positive
Pg.sequence("counter", "app", { cache: -1n })
// @ts-expect-error numeric options are safe integers
Pg.sequence("counter", { max: 9007199254740992 })
// @ts-expect-error fractions cannot be sequence values
Pg.sequence("counter", { start: 1.25 })
// @ts-expect-error signed bigint overflow
Pg.sequence("counter", { max: "9223372036854775808" })
// @ts-expect-error smallint underflow
Pg.sequence("counter", { dataType: "smallint", min: -32769 })
// @ts-expect-error compare bounds across the accepted representations
Pg.sequence("counter", { min: -10n, max: "-11" })
// @ts-expect-error a sequence requires distinct bounds
Pg.sequence("counter", { min: "11", max: 11 })
// @ts-expect-error start is outside the declared interval
Pg.sequence("counter", { start: "51", min: 4, max: 50n })
// @ts-expect-error descending sequences default to a maximum of -1
Pg.sequence("counter", { increment: -2, start: 0 })
// @ts-expect-error ascending sequences default to a minimum of 1
Pg.sequence("counter", { start: -1 })
