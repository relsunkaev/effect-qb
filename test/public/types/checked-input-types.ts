import * as Schema from "effect/Schema"
import { Column as C, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const uuid = "f4f32cc4-1ac0-4e12-879e-a5eacea155cf"
const rows = Table.make("input_rows", {
  id: C.uuid().pipe(C.strictInput),
  n: C.int(),
  code: C.varchar(3),
  rank: Pg.Column.int2().pipe(C.strictInput),
  money: C.number({ precision: 4, scale: 2 }).pipe(C.strictInput)
})
const row = { id: uuid, n: 1, code: "any", rank: 32767, money: C.checkValue(rows.money, "99.99") } as const
Q.insert(rows, row)
Q.update(rows, { rank: -32768 })
Q.update(rows, { n: Q.literal(3) })
// @ts-expect-error wrapping a literal cannot bypass integral checks
Q.update(rows, { n: Q.literal(1.25) })
// @ts-expect-error an explicit SQL literal also retains its width
Q.update(rows, { code: Q.literal("long") })
Q.insert(rows, { ...row, rank: 0 })
Q.literal(C.checkValue(C.int(), -1))
// @ts-expect-error integer literals cannot be fractional
C.checkValue(C.int(), 0.5)
// @ts-expect-error a fractional integer still fails on ordinary direct writes
Q.insert(rows, { ...row, n: 1.5 })
// @ts-expect-error overflow in a PostgreSQL smallint
Q.update(rows, { rank: -32769 })
// @ts-expect-error a strict UUID expects the canonical syntax
Q.update(rows, { id: "not-a-uuid" })
// @ts-expect-error overlong values do not satisfy the varchar codec
Q.update(rows, { code: "abcd" })
// @ts-expect-error precision overflow
C.checkValue(rows.money, "100.1")
// @ts-expect-error loss of fractional precision
C.checkValue(rows.money, "0.123")
// @ts-expect-error noncanonical decimal string
C.checkValue(rows.money, "1.20")
// @ts-expect-error a plain integer still has bounded precision
C.checkValue(C.number({ precision: 2 }), "111")
// @ts-expect-error implicit scale is zero
C.checkValue(C.number({ precision: 2 }), "1.1")
// @ts-expect-error the default character width is one
C.checkValue(C.char(), "AA")
const hundreds = C.number({ precision: 2, scale: -2 })
C.checkValue(hundreds, "9900")
// @ts-expect-error negative scales require exact multiples
C.checkValue(hundreds, "9901")
// @ts-expect-error too many digits after removing the trailing zeroes
C.checkValue(hundreds, "10000")
const tiny = C.number({ precision: 2, scale: 4 })
C.checkValue(tiny, "0.0099")
// @ts-expect-error scale greater than precision requires leading fractional zeros
C.checkValue(tiny, "0.099")
C.checkValue(C.bigint(), "-9223372036854775808")
// @ts-expect-error int8 overflow
C.checkValue(Pg.Column.int8(), "9223372036854775808")
C.checkValue(C.date(), "2024-02-29")
C.checkValue(C.date(), "2000-02-29")
// @ts-expect-error a century not divisible by 400 is not a leap year
C.checkValue(C.date(), "1900-02-29")
// @ts-expect-error a non-leap year
C.checkValue(C.date(), "2025-02-29")
C.checkValue(C.time(), "12:59:40.4")
C.checkValue(Pg.Column.timetz(), "12:59:40.4+02:00")
C.checkValue(Pg.Column.timestamptz(), "2024-01-02T12:00:00Z")
// @ts-expect-error month 13
C.checkValue(C.date(), "2024-13-01")
// @ts-expect-error invalid calendar day
C.checkValue(C.date(), "2024-04-31")
// @ts-expect-error invalid hour
C.checkValue(C.time(), "24:00:00")
// @ts-expect-error invalid minutes
C.checkValue(C.timestamp(), "2024-01-01T00:60:00")
// @ts-expect-error missing time offset
C.checkValue(Pg.Column.timestamptz(), "2024-12-01T20:30:00")
// @ts-expect-error a UUID cannot contain a non-hex digit
C.checkValue(C.uuid(), "f4f32cc4-1ac0-4e12-879e-a5eacea155cg")
declare const dynamic: string
const valid = C.checkValue(C.uuid(), dynamic)
Q.update(rows, { id: valid })
// @ts-expect-error raw strings do not carry a validated-value brand
const noCheck: typeof valid = dynamic
declare const maybe: "valid" | "bad"
const code = C.varchar(4)
// @ts-expect-error one member of the union is overlong
C.checkValue(code, maybe)

Pg.Bulk.insert(rows, [row])
// @ts-expect-error each input row is checked
Pg.Bulk.insert(rows, [row, { ...row, rank: 32768 }])
// @ts-expect-error batches share the UUID contract
Pg.Executor.insertMany(rows, [{ ...row, id: "not-a-uuid" }])
const statement = Statement.make({ id: rows.id, rank: rows.rank, code: rows.code },
  ({ id, rank, code }) => Q.select({ id, rank, code }))
const compiled = Pg.Compiler.compile(statement)
compiled.bind({ rank: 7, id: uuid, code: "xyz" })
compiled.bind({ rank: 7, id: valid, code: "xyz" })
// @ts-expect-error statement input retains integer bounds
compiled.bind({ id: uuid, rank: 32768, code: "xyz" })
// @ts-expect-error statement input retains column width
compiled.bind({ id: uuid, rank: 7, code: "long" })
// @ts-expect-error a malformed UUID cannot bypass checks at the binding boundary
compiled.bindEffect({ id: "bad", rank: 7, code: "ok" })
const numericText = Table.make("text_value", { n: C.text().pipe(C.schema(Schema.NumberFromString)) })
Q.insert(numericText, { n: 1.5 })

const ordinary = Statement.make({ i: C.int() }, ({ i }) => Q.select({ i }))
Pg.Compiler.compile(ordinary).bind({ i: 2 })
// @ts-expect-error even an ordinary statement rejects a fractional integer
Pg.Compiler.compile(ordinary).bind({ i: 2.25 })
// @ts-expect-error direct batch insert checks fractional integers
Pg.Executor.insertMany(rows, [{ ...row, n: 4.2 }])
