import { expect, test } from "bun:test"
import { Cast, Column, Projection, Query, Table, Type } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"

test("dialect COALESCE helpers carry shared mappings into window defaults and projections", () => {
  const mapping = Column.driverValueMapping({
    toDriver: value => "db:" + String(value), fromDriver: value => String(value).slice(3)
  })
  const rows = Table.make("codes", {
    id: Column.int(), value: Column.text().pipe(mapping), alternate: Column.text().pipe(mapping, Column.nullable)
  })
  const spec = { orderBy: [{ value: rows.id }] } as const
  const mysql = Query.select({
    code: Query.lag(Mysql.Function.coalesce(rows.alternate, rows.value), { spec, default: "a" })
  }).pipe(Query.from(rows))
  const sqlite = Query.select({
    code: Query.lag(Sqlite.Function.coalesce(rows.alternate, rows.value), { spec, default: "a" })
  }).pipe(Query.from(rows))
  const my = Mysql.Renderer.make().render(mysql)
  const sq = Sqlite.Renderer.make().render(sqlite)
  expect(my.params).toEqual(["db:a"])
  expect(sq.params).toEqual([1, "db:a"])
  expect(Projection.compile(mysql).decode(my, { code: "db:a" })).toEqual({ code: "a" })
  expect(Projection.compile(sqlite).decode(sq, { code: "db:b" })).toEqual({ code: "b" })
})

test("mixed type mappings are removed at the array leaf without changing the original input", () => {
  const mapped = Pg.Type.driverValueMapping(Type.text(), {
    selectSql: sql => `upper(${sql})`, fromDriver: value => String(value).slice(1)
  })
  const first = Cast.to("{{Mgreen}}", Pg.Type.array(Pg.Type.array(mapped)))
  const plain = Cast.to("{{blue}}", Pg.Type.array(Pg.Type.array(Type.text())))
  const mixed = Query.coalesce(first, plain)
  const report = Query.select({ mixed, first })
  const rendered = Pg.Renderer.make().render(report)
  expect(rendered.sql.match(/upper\(/g)).toHaveLength(1)
  const raw = { mixed: [["blue"]], first: [["MGREEN"]] }
  expect(Projection.compile(report).decode(rendered, raw)).toEqual({ mixed: [["blue"]], first: [["GREEN"]] })
})
