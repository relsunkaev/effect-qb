import { Column, Query as Q, Scalar, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const refs = Table.make("refs", {
  sequence: Column.text(),
  optional: Column.varchar(64).pipe(Column.nullable),
  created: Column.timestamp(),
  enabled: Column.boolean(),
  uid: Column.uuid(),
  reference: Pg.Column.regclass(),
  oid: Pg.Column.oid()
})
const pg = Pg.Renderer.make()
const next = Pg.Function.nextVal(refs.sequence)
const pending = Q.select({ next })
// @ts-expect-error the sequence argument needs its FROM source
pg.render(pending)
pg.render(pending.pipe(Q.from(refs)))
const name: "refs" = null! as Scalar.DependenciesOf<typeof next>
const write: Q.CapabilitiesOfPlan<typeof pending> = "write"
const int8: "int8" = next[Scalar.TypeId].dbType.kind

const values = Q.select({
  text: next,
  explicit: Pg.Function.nextVal(refs.reference),
  oid: Pg.Function.nextVal(refs.oid),
  optional: Pg.Function.nextVal(refs.optional),
  absent: Pg.Function.nextVal(null),
  literal: Pg.Function.nextVal("app.ids"),
  qualified: Pg.Function.nextVal(Pg.Schema.make("app").sequence("ids")),
  dynamic: Pg.Function.call("pg_catalog.nextval", refs.optional)
}).pipe(Q.from(refs))
pg.render(values)
declare const row: Q.ResultRow<typeof values>
const ids: Scalar.BigIntString[] = [row.text, row.explicit, row.oid, row.literal, row.qualified]
const missing: null = row.absent
const maybe: typeof row.optional = null
// @ts-expect-error a nullable input can return SQL NULL
const required: Scalar.BigIntString = row.dynamic

const grouped = Pg.Function.nextVal(Q.max(refs.sequence))
const kind: "aggregate" = grouped[Scalar.TypeId].kind
pg.render(Q.select({ grouped }).pipe(Q.from(refs)))
const typed = Pg.Compiler.compile(Statement.make({ name: refs.sequence }, p => Q.select({ id: Pg.Function.nextVal(p.name) })))
typed.bind({ name: "ids" })
// @ts-expect-error the function retains its statement argument
typed.bind({})
const qualifiedNext = Q.select({ id: Pg.Function.call("pg_catalog.nextval", "ids") })
const writeQualified: Q.CapabilitiesOfPlan<typeof qualifiedNext> = "write"
// @ts-expect-error a sequence advance is a write
Pg.Executor.make().pipe(Pg.Executor.readOnly).execute(qualifiedNext)

// @ts-expect-error no implicit regclass conversion from boolean
Pg.Function.nextVal(refs.enabled)
// @ts-expect-error raw numbers do not name a sequence
Pg.Function.nextVal(42)
// @ts-expect-error no empty regclass name
Pg.Function.nextVal("")
// @ts-expect-error wrapped empty names are equally invalid
Pg.Function.nextVal(Q.literal(""))
// @ts-expect-error no NUL in a sequence name
Pg.Function.nextVal("app.\0bad")
// @ts-expect-error no implicit regclass conversion from UUID
Pg.Function.nextVal(refs.uid)
// @ts-expect-error PostgreSQL nextval does not accept a MySQL expression
Pg.Function.nextVal(My.Function.lower("ids"))
declare const either: typeof refs.sequence | typeof refs.enabled
// @ts-expect-error every possible argument must be legal
Pg.Function.nextVal(either)
// @ts-expect-error mixed-case calls must not bypass the overload
Pg.Function.call("NEXTVAL", false)
// @ts-expect-error zero-argument overload cannot take a sequence
Pg.Function.call("uuid_generate_v4", "ids")

const year = Pg.Function.call("extract", Q.literal("year"), refs.created)
const unbound = Q.select({ year })
// @ts-expect-error EXTRACT retains its argument's dependency
pg.render(unbound)
pg.render(unbound.pipe(Q.from(refs)))
const aggregate = Pg.Function.call("extract", "year", Q.max(refs.created))
const aggregateKind: "aggregate" = aggregate[Scalar.TypeId].kind
const pgValues = Q.select({
  year, day: Pg.Function.call("EXTRACT", "DAY", refs.created),
  hour: Pg.Function.call("extract", "hour", Pg.Function.localTime()),
  zone: Pg.Function.call("extract", "timezone", Pg.Function.currentTimestamp()),
  unknown: Pg.Function.call("custom.convert", refs.sequence),
  missing: Pg.Function.call("extract", "epoch", null),
  normalized: Pg.Function.call("pg_catalog.lower", refs.sequence),
  today: Pg.Function.call("current_date")
}).pipe(Q.from(refs))
declare const measured: Q.ResultRow<typeof pgValues>
const decimals: Scalar.DecimalString[] = [measured.year, measured.day, measured.hour, measured.zone]
const date: Scalar.LocalDateString = measured.today
const lower: string = measured.normalized
const empty: null = measured.missing
// @ts-expect-error arbitrary functions have no declared return type
const guessed: string = measured.unknown
const opaque = Q.select({ value: Sq.Function.call("nextval", "ids"), id: Sq.Function.call("uuid_generate_v4") })
const undeclared: Q.CapabilitiesOfPlan<typeof opaque> = "opaque"
// @ts-expect-error unregistered SQLite functions do not imply PostgreSQL sequence writes
const implicitWrite: Q.CapabilitiesOfPlan<typeof opaque> = "write"
const sqlDate = new Date()
const mysql = Q.select({ value: My.Function.call("extract", "day_microsecond", sqlDate) })
const sqlite = Q.select({ value: Sq.Function.call("extract", "year", sqlDate) })
const mysqlResult: Scalar.BigIntString | null = (null! as Q.ResultRow<typeof mysql>).value
const sqliteResult: number | null = (null! as Q.ResultRow<typeof sqlite>).value
// @ts-expect-error a standard literal cannot erase the function dialect
Sq.Renderer.make().render(Q.select({ value: Pg.Function.call("extract", "year", Q.literal(sqlDate)) }))

// @ts-expect-error unknown field and non-temporal source
Pg.Function.call("extract", "bogus", true)
// @ts-expect-error field validation applies to wrapped literals
Pg.Function.call("extract", Q.literal("bogus"), sqlDate)
// @ts-expect-error a boolean is not a temporal value
Pg.Function.call("EXTRACT", "year", refs.enabled)
// @ts-expect-error dates have no hour field
Pg.Function.call("extract", "hour", Pg.Function.currentDate())
// @ts-expect-error timezone extraction requires a zoned source
Pg.Function.call("extract", "timezone", refs.created)
// @ts-expect-error the field is syntax, never a column reference
Pg.Function.call("extract", refs.sequence, refs.created)
// @ts-expect-error a PostgreSQL time cannot be a MySQL input
My.Function.call("extract", "hour", Pg.Function.currentTime())
// @ts-expect-error unknown MySQL unit
My.Function.call("extract", "epoch", sqlDate)
// @ts-expect-error SQLite has no native MySQL compound unit
Sq.Function.call("extract", "day_microsecond", sqlDate)
// @ts-expect-error SQL keyword arity cannot be bypassed with upper case
Pg.Function.call("CURRENT_DATE", refs.sequence)
// @ts-expect-error PostgreSQL lower has no UUID overload
Pg.Function.call("pg_catalog.lower", refs.uid)
declare const unit: "year" | "bogus"
// @ts-expect-error all units must be supported
Pg.Function.call("extract", unit, sqlDate)

const numbers = Q.select({ xs: Pg.Function.call("array", 1, 2.5, null) })
declare const elements: Q.ResultRow<typeof numbers>
const array: readonly (number | null)[] = elements.xs
// @ts-expect-error PostgreSQL requires nonempty ARRAY elements without an explicit array cast
Pg.Function.call("array")
// @ts-expect-error ARRAY element types must resolve to a common PostgreSQL type
Pg.Function.call("ARRAY", true, 2)
// @ts-expect-error PostgreSQL ARRAY syntax is unavailable in SQLite
Sq.Function.call("array", 1, 2)
// @ts-expect-error PostgreSQL ARRAY syntax is unavailable in MySQL
My.Function.call("array", 1, 2)
declare const eitherDate: Date | typeof refs.created
const conditional = Q.select({ n: Pg.Function.call("extract", "year", eitherDate) })
// @ts-expect-error an expression-or-literal union still needs its table
pg.render(conditional)
declare const eitherArgs: readonly ["year", Date] | readonly ["bogus", Date]
// @ts-expect-error spreading a union must check the invalid branch
Pg.Function.call("extract", ...eitherArgs)
