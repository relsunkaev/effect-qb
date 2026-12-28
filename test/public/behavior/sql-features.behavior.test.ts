import { describe, expect, test } from "bun:test"
import { Column, ForeignKey, Json, PrimaryKey, Query as Q, Table, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("items", {
  id: Column.int().pipe(Column.primaryKey),
  title: Column.text()
})
const ids = Q.select({ id: items.id }).pipe(Q.from(items))
const locked = ids.pipe(Q.lock("share"))
const regex = Q.regexMatch(items.title, "[a-z]+")
const matching = ids.pipe(Q.where(Q.not(Q.orAll([regex, Q.eq(items.id, 1)]))))

describe("SQL feature requirements", () => {
  test("CREATE TABLE considers column and key syntax without restricting table reads", () => {
    const deferred = Table.make("deferred", { id: Column.int(), title: Column.text() }).pipe(
      PrimaryKey.make((table) => table.id).pipe(Pg.PrimaryKey.deferrable),
      Unique.make((table) => table.title).pipe(Pg.Unique.nullsNotDistinct)
    )
    const child = Table.make("child", { parentId: Column.int() }).pipe(
      ForeignKey.make((table) => table.parentId, () => items.id).pipe(Pg.ForeignKey.initiallyDeferred)
    )
    const profiles = Table.make("profiles", {
      id: Column.int().pipe(Pg.Column.identityByDefault),
      tags: Column.text().pipe(Pg.Column.array()),
      title: Column.text().pipe(Column.unique.options({ deferrable: true }))
    })
    expect(Q.analyze(Q.createTable(profiles))).toMatchObject({
      requirements: ["identityColumn", "arrayColumn", "deferrableUnique"], dialects: ["postgres"]
    })
    expect(Q.analyze(Q.createTable(deferred))).toMatchObject({
      requirements: ["deferrablePrimaryKey", "uniqueNullsNotDistinct"], dialects: ["postgres"]
    })
    expect(Q.analyze(Q.createTable(child))).toMatchObject({
      requirements: ["deferrableForeignKey"], dialects: ["postgres", "sqlite"]
    })
    expect(Q.analyze(Q.select({ id: deferred.id }).pipe(Q.from(deferred))).dialects).toEqual(["postgres", "mysql", "sqlite"])
  })

  test("exposes the same named feature in analysis and a compiler rejection", () => {
    const plan = Q.select({ details: { flags: Json.buildArray(Q.exists(matching)) } })
    expect(Q.analyze(plan)).toMatchObject({ requirements: ["regex"], dialects: ["postgres", "mysql"] })
    expect(Q.supportsFeature("sqlite", "regex")).toBe(false)
    expect(Q.supportsFeature("mysql", "regex")).toBe(true)
    expect(() => Sq.Compiler.compile(plan as never)).toThrow(Q.UnsupportedCapabilityError)
    try {
      Sq.Renderer.make().render(plan as never)
      throw new Error("Unexpectedly rendered a regular expression on SQLite")
    } catch (error) {
      expect(Q.isUnsupportedCapabilityError(error)).toBe(true)
      expect(error).toMatchObject({ dialect: "sqlite", feature: "regex" })
    }
  })

  test("checks resolved runtime branches, including nested options and aliases", () => {
    const maybeLock = (enabled: boolean) => ids.pipe(Q.when(enabled, Q.lock("update")))
    const sqlite = Sq.Renderer.make()
    expect(sqlite.render(maybeLock(false) as never).sql).toContain("select")
    expect(() => sqlite.render(maybeLock(true) as never)).toThrow(Q.UnsupportedCapabilityError)
    const flags = Q.values([{ flag: Q.exists(locked) }]).pipe(Q.as("flags"))
    const arrays = Q.unnest({ flag: [Q.exists(locked)] }, "arrays")
    for (const plan of [
      Q.select({ flag: flags.flag }).pipe(Q.from(flags)),
      Q.select({ flag: arrays.flag }).pipe(Q.from(arrays)),
      Q.insert(Table.make("checks", { flag: Column.boolean() })).pipe(Q.from(Q.values([{ flag: Q.exists(locked) }])))
    ]) {
      expect(Q.analyze(plan).requirements).toEqual(["rowLocking"])
      expect(() => sqlite.render(plan as never)).toThrow(Q.UnsupportedCapabilityError)
    }
  })

  test("restricts DDL options and mutations without narrowing portable plans", () => {
    const mysql = My.Renderer.make()
    expect(mysql.render(Q.createIndex(items, "id", { ifNotExists: false })).sql).toContain("create index")
    expect(() => mysql.render(Q.createIndex(items, "id", { ifNotExists: true }) as never))
      .toThrow(Q.UnsupportedCapabilityError)
    const change = Q.update(items, { title: "active" }).pipe(My.Query.ignore, My.Query.orderBy(items.id), My.Query.limit(1))
    expect(Q.analyze(change).dialects).toEqual(["mysql"])
    expect(mysql.render(change).sql).toContain("update ignore")
    expect(() => Pg.Renderer.make().render(change as never)).toThrow(Q.UnsupportedCapabilityError)
  })
})
