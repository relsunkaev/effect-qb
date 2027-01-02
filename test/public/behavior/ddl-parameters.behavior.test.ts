import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column as C, Query as Q, Table, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const pg = Pg.Renderer.make()
const my = My.Renderer.make()
const sq = Sq.Renderer.make()
const times = Table.make("times", {
  a: C.time(0), b: C.datetime(3), c: C.timestamp(6), n: C.number({ precision: 65, scale: 30 })
})

test("temporal precision qualifies a column after resolving its target dialect", () => {
  const plan = Q.createTable(times)
  expect(pg.render(plan).sql).toBe(
    'create table "times" ("a" time(0) not null, "b" timestamp(3) not null, "c" timestamp(6) not null, "n" decimal(65,30) not null)'
  )
  expect(my.render(plan).sql).toBe(
    'create table `times` (`a` time(0) not null, `b` datetime(3) not null, `c` timestamp(6) not null, `n` decimal(65,30) not null)'
  )
  const zoned = Table.make("zoned", {
    a: Pg.Column.timetz(0), b: Pg.Column.timestamptz(6), c: Pg.Column.interval(3),
    d: C.datetime(4).pipe(Pg.Column.array(), Pg.Column.array())
  })
  expect(pg.render(Q.createTable(zoned)).sql).toBe(
    'create table "zoned" ("a" timetz(0) not null, "b" timestamptz(6) not null, "c" interval(3) not null, "d" timestamp(4)[][] not null)'
  )
  expect(Type.numeric().kind).toBe("numeric")
  expect(Type.decimal().kind).toBe("decimal")
})

test("SQLite records declarations as affinity hints and leaves the stored number unrounded", () =>
  Effect.runPromise(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Sq.Executor.make()
    yield* db.execute(Q.createTable(times))
    const columns = yield* sql.unsafe<{ type: string }>("pragma table_info(times)")
    expect(columns.map(column => column.type)).toEqual(["time(0)", "datetime(3)", "datetime(6)", "decimal(65,30)"])
    const table = Table.make("loose", { n: C.number({ precision: 2, scale: -1 }) })
    yield* db.execute(Q.createTable(table))
    yield* sql.unsafe("insert into loose(n) values (2.125)")
    expect(yield* sql.unsafe("select n from loose")).toEqual([{ n: 2.125 }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

test("wide sizes and numeric parameters restrict table creation only where unsupported", () => {
  const create = (column: C.Any) => Q.createTable(Table.make("params", { v: column }))
  const broad = (precision: number, scale: number) => C.number({ precision, scale })
  for (const value of [C.char(256), C.varchar(65536), broad(66, 0), broad(40, 31), broad(1, 4), broad(1000, -1000)]) {
    const plan = create(value)
    expect(() => my.render(plan as never)).toThrow("outside MySQL limits")
    expect(pg.render(plan as never).sql).toContain("create table")
    expect(sq.render(plan as never).sql).toContain("create table")
  }
  for (const value of [C.char(10485761), broad(1001, 0), broad(2, -1001), broad(2, 1001)]) {
    const plan = create(value)
    expect(() => pg.render(plan as never)).toThrow("outside PostgreSQL")
    expect(() => my.render(plan as never)).toThrow("MySQL")
    expect(sq.render(plan as never).sql).toContain("create table")
  }
  const wide = Table.make("wide", { label: C.varchar(65536).pipe(C.nullable) })
  expect(my.render(Q.select({ label: wide.label }).pipe(Q.from(wide))).sql).toContain("select")
  expect(() => pg.render(Q.createTable(Table.make("zero", { label: C.varchar(0) })) as never)).toThrow("zero-length")
  expect(() => Pg.domain("invalid", broad(1001, 0))).toThrow("PostgreSQL-compatible")
  expect(() => broad(1001, 0).pipe(Pg.Column.array())).toThrow("PostgreSQL-compatible")
  expect(Pg.Metadata.toDomainModel(Pg.domain("tiny", C.number({ precision: 1, scale: 1000 }))).baseType)
    .toBe("decimal(1,1000)")
})

test("dynamic dimensions are checked before they can be interpolated into DDL", () => {
  for (const n of [-1, Number.NaN, Number.POSITIVE_INFINITY, 2.5, 2 ** 53]) {
    expect(() => C.varchar(n)).toThrow("Column length")
    expect(() => C.char(n)).toThrow("Column length")
    expect(() => C.number({ precision: n })).toThrow("Numeric precision")
    expect(() => C.time(n)).toThrow("Fractional second precision")
    expect(() => Pg.Column.timetz(n)).toThrow("Fractional second precision")
  }
  for (const n of [Number.NaN, 2.5, 2 ** 53]) {
    expect(() => C.number({ precision: 2, scale: n })).toThrow("Numeric scale")
  }
  expect(() => C.number({ scale: 2 } as never)).toThrow("requires a precision")
  for (const sql of ["timestamp(7) with time zone", "CHAR(0)", "numeric(1,-1001)[]", "decimal(1.5)", "bit(0)"]) {
    expect(() => Pg.Column.ddlType(sql)).toThrow("must be an integer")
  }
  expect(C.text().pipe(Pg.Column.ddlType("character varying(0010)")).metadata.ddlType)
    .toBe("character varying(0010)")
})
