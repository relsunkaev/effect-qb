import { Cast, Column as C, Query as Q, Table, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { ddlScenarios as ddl } from "../conformance/ddl.js"

const pg = Pg.Renderer.make()
const my = My.Renderer.make()
const sq = Sq.Renderer.make()
const temporal = Table.make("times", { a: C.time(0), b: C.datetime(3), c: C.timestamp(6) })
pg.render(Q.createTable(temporal))
my.render(Q.createTable(temporal))
sq.render(Q.createTable(temporal))
pg.render(Q.createTable(Table.make("zoned", {
  a: Pg.Column.timetz(0), b: Pg.Column.timestamptz(6), c: Pg.Column.interval(3)
})))

const common = Table.make("common", {
  short: C.char(255), text: C.varchar(1024), numeral: C.number({ precision: 65, scale: 30 })
})
my.render(Q.createTable(common))
pg.render(Q.createTable(common))
sq.render(Q.createTable(common))
my.render(ddl.zeroLengthColumn.plan)
pg.render(ddl.extendedColumnParameters.plan)
sq.render(ddl.sqliteColumnParameters.plan)

const wide = Table.make("wide", { text: C.varchar(10485760).pipe(C.nullable) })
pg.render(Q.createTable(wide))
my.render(Q.select({ text: wide.text }).pipe(Q.from(wide)))
my.render(Q.dropTable(wide))
// @ts-expect-error nullable does not erase the MySQL length limit on CREATE TABLE
my.render(Q.createTable(wide))
// @ts-expect-error MySQL CHAR is limited to 255
My.Compiler.compile(Q.createTable(Table.make("fixed", { code: C.char(256) })))
// @ts-expect-error MySQL DECIMAL must fit 65 total digits
my.render(Q.createTable(Table.make("digits", { n: C.number({ precision: 66 }) })))
// @ts-expect-error MySQL DECIMAL must fit 30 fractional digits
my.render(Q.createTable(Table.make("scale", { n: C.number({ precision: 40, scale: 31 }) })))
// @ts-expect-error MySQL DECIMAL scale cannot exceed precision
my.render(Q.createTable(Table.make("tiny", { n: C.number({ precision: 3, scale: 4 }) })))
// @ts-expect-error MySQL cannot round to a negative scale
my.render(Q.createTable(Table.make("negative", { n: C.number({ precision: 3, scale: -1 }) })))
// @ts-expect-error PostgreSQL length must be positive
pg.render(ddl.zeroLengthColumn.plan)
// @ts-expect-error PostgreSQL maximum length is 10,485,760
pg.render(Q.createTable(Table.make("oversized", { label: C.char(10485761) })))
// @ts-expect-error PostgreSQL numeric precision cannot exceed 1000, including on a domain
Pg.domain("amount", C.number({ precision: 1001 }))
// @ts-expect-error PostgreSQL array elements must also have a legal length
C.varchar(0).pipe(Pg.Column.array())
// @ts-expect-error PostgreSQL numeric scale cannot exceed 1000
pg.render(Q.createTable(Table.make("scale", { n: C.number({ precision: 2, scale: 1001 }) })))
// @ts-expect-error PostgreSQL numeric scale cannot be below -1000
pg.render(Q.createTable(Table.make("scale", { n: C.number({ precision: 2, scale: -1001 }) })))
Pg.domain("amount", C.number({ precision: 1000, scale: -1000 }))
Pg.domain("tiny", C.number({ precision: 1, scale: 1000 }))

declare const dynamic: number
declare const choice: 1 | -1
C.char(dynamic)
C.datetime(dynamic)
C.number({ precision: dynamic, scale: dynamic })
// @ts-expect-error negative lengths are invalid
C.varchar(-1)
// @ts-expect-error a possible negative length must be ruled out
C.char(choice)
// @ts-expect-error fractional lengths are invalid
C.char(2.5)
// @ts-expect-error precision is positive
C.number({ precision: 0 })
// @ts-expect-error scale needs a precision
C.number({ scale: 1 })
// @ts-expect-error scale is an integer
C.number({ precision: 4, scale: 1.5 })
// @ts-expect-error precision is an integer
C.number({ precision: 2.3 })
// @ts-expect-error maximum fractional precision is six
C.time(7)
// @ts-expect-error negative precision is invalid
C.timestamp(-1)
// @ts-expect-error fractional precision must itself be an integer
C.datetime(2.5)
// @ts-expect-error PostgreSQL time with zone has the same precision limit
Pg.Column.timetz(7)
// @ts-expect-error PostgreSQL intervals have the same precision limit
Pg.Column.interval(8)

Pg.Column.ddlType("character varying(128)")
Pg.Column.ddlType("numeric(2, -5)[]")
Pg.Column.ddlType('"app"."custom"(42)')
// @ts-expect-error built-in PostgreSQL lengths are checked even on explicit DDL overrides
Pg.Column.ddlType("varchar(0)")
// @ts-expect-error known type modifiers on array elements are checked
Pg.Column.ddlType("numeric(1001,2)[]")
// @ts-expect-error built-in precision is checked even with a trailing time zone
Pg.Column.ddlType("TIMESTAMP(7) with time zone")

Cast.to(2, Type.decimal())
// @ts-expect-error portable casts do not take column precision or scale
Type.numeric({ precision: 4, scale: 2 })
