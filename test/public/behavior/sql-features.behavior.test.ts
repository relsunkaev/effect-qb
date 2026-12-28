import { describe, expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import { Column, ForeignKey, Json, PrimaryKey, Query as Q, Statement, Table, Unique } from "effect-qb"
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
      title: Column.text().pipe(Pg.Column.unique.options({ deferrable: true }))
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

  test("scalar and quantified subqueries reject invalid projections before rendering", () => {
    const wide = Q.select({ id: items.id, title: items.title }).pipe(Q.from(items))
    const nested = Q.select({ item: { id: items.id } }).pipe(Q.from(items))
    for (const invalid of [wide, nested, Q.select()]) {
      expect(() => Q.scalar(invalid as never)).toThrow(/exactly one top-level expression/)
      expect(() => Q.inSubquery(1, invalid as never)).toThrow(/exactly one top-level expression/)
      expect(() => Q.compareAny(1, invalid as never, "eq")).toThrow(/exactly one top-level expression/)
      expect(() => Q.compareAll(1, invalid as never, "eq")).toThrow(/exactly one top-level expression/)
    }
    expect(() => Q.exists(wide)).not.toThrow()
  })

  test("untyped insert sources reject extra and generated columns", () => {
    const target = Table.make("target", { id: Column.int(), generated: Column.int().pipe(Column.generated(Q.literal(2))) })
    const insert = Q.insert(target)
    for (const extra of [
      Q.select({ id: items.id, title: items.title }).pipe(Q.from(items)),
      Q.values([{ id: 1, title: "extra" }]),
      Q.unnest({ id: [1], title: ["extra"] }, "values")
    ]) {
      expect(() => Q.from(extra)(insert as never)).toThrow(/unknown insert column 'title'/)
    }
    expect(() => Q.from(Q.values([{ id: 1, generated: 2 }]))(insert as never)).toThrow(/generated column 'generated'/)
    const nested = Q.select({ id: { value: items.id } }).pipe(Q.from(items))
    expect(() => Q.from(nested)(insert as never)).toThrow(/flat projection/)
    expect(() => Q.from(items)(insert as never)).toThrow(/INSERT source/)
  })

  test("updates validate writable columns across direct, conflict, multi-table and merged writes", () => {
    const target = Table.make("target", { id: Column.int().pipe(Column.primaryKey), derived: Column.int().pipe(Column.generated(Q.literal(2))) })
    const changes = { derived: 2 } as never
    expect(() => Q.update(target, changes)).toThrow(/generated column 'derived'/)
    expect(() => Q.update(target, { absent: Q.literal(1) } as never)).toThrow(/unknown update column 'absent'/)
    expect(() => My.Query.update([target, items] as const, { target: changes } as never)).toThrow(/generated column 'derived'/)
    expect(() => Q.upsert(target, { id: 1 }, "id", changes)).toThrow(/generated column 'derived'/)
    expect(() => Q.insert(target, { id: 1 }).pipe(Q.onConflict("id", { update: changes }))).toThrow(/generated column 'derived'/)
    expect(() => Q.merge(target, items, Q.eq(target.id, items.id), {
      whenMatched: { update: changes }
    })).toThrow(/generated column 'derived'/)
  })

  test("an empty update cannot produce a blank SET or silently become DO NOTHING", () => {
    const row = { id: 1, title: "a" }
    const incoming = Table.alias(items, "incoming")
    const empty = {} as never
    expect(() => Q.update(items, empty)).toThrow(/at least one assignment/)
    expect(() => Q.upsert(items, row, "id", empty)).toThrow(/at least one assignment/)
    expect(() => Q.insert(items, row).pipe(Q.onConflict("id", { update: empty }))).toThrow(/at least one assignment/)
    expect(() => Q.merge(items, incoming, Q.eq(items.id, incoming.id), {
      whenMatched: { update: empty }
    })).toThrow(/at least one assignment/)
    expect(() => My.Query.update([items, incoming], { items: empty } as never)).toThrow(/at least one assignment/)
    expect(() => My.Query.update([items, incoming], { items: { title: "b" }, typo: { title: "b" } } as never))
      .toThrow(/unknown update target 'typo'/)
    expect(Pg.Renderer.make().render(Q.insert(items, row).pipe(Q.onConflict("id"))).sql).toContain("do nothing")
  })

  test("untyped MERGE actions must be unambiguous and have distinct sources", () => {
    const incoming = Table.alias(items, "incoming")
    const on = Q.eq(items.id, incoming.id)
    expect(() => Q.merge(items, items as never, on, { whenMatched: { delete: true } })).toThrow(/different names/)
    expect(() => Q.merge(items, incoming, on, {} as never)).toThrow(/at least one action/)
    for (const value of [true, "false", false, null]) {
      expect(() => Q.merge(items, incoming, on, {
        whenMatched: { update: { title: "b" }, delete: value } as never
      })).toThrow(/one UPDATE or DELETE/)
    }
    for (const update of [null, false, "invalid", []] as never[]) {
      expect(() => Q.merge(items, incoming, on, { whenMatched: { update } })).toThrow(/update values/)
      expect(() => Q.upsert(items, { id: 1, title: "a" }, "id", update)).toThrow(/update values/)
      expect(() => Q.insert(items, { id: 1, title: "a" }).pipe(Q.onConflict("id", { update })))
        .toThrow(/update values/)
    }
    expect(Pg.Renderer.make().render(Q.merge(items, incoming, on, { whenMatched: { delete: true } })).sql)
      .toContain("when matched then delete")
    expect(() => Q.merge(items, incoming, on, { whenNotMatched: { values: {} as never } }))
      .toThrow(/at least one insert value/)
  })

  test("MERGE only sees the source in a WHEN NOT MATCHED action", () => {
    const incoming = Table.alias(items, "incoming")
    const on = Q.eq(items.id, incoming.id)
    const values = { id: incoming.id, title: incoming.title }
    const pg = Pg.Renderer.make()
    for (const whenNotMatched of [
      { values, predicate: Q.isNull(items.title) },
      { values: { ...values, title: items.title } }
    ]) {
      const invalid = Q.merge(items, incoming, on, { whenNotMatched })
      expect(() => pg.render(invalid as never)).toThrow("Unbound source 'items'")
    }
    const valid = Q.merge(items, incoming, on, { whenNotMatched: { values, predicate: Q.gt(incoming.id, 0) } })
    expect(pg.render(valid).sql).toContain("when not matched and")
  })

  test("insert validation distinguishes overridable and generated identity columns", () => {
    const log = Table.make("log", {
      id: Column.int().pipe(Pg.Column.identityAlways, Column.primaryKey),
      position: Column.int().pipe(Pg.Column.identityByDefault)
    })
    const renderer = Pg.Renderer.make()
    expect(renderer.render(Q.insert(log, { position: 1 })).params).toEqual([1])
    expect(renderer.render(Q.insert(log).pipe(Q.from(Q.values([{ position: 2 }])))).params).toEqual([2])
    expect(() => Q.insert(log, { id: 1 } as never)).toThrow(/generated column 'id'/)
    expect(() => Q.upsert(log, { id: 1 } as never, "id")).toThrow(/generated column 'id'/)
    expect(() => Q.merge(log, items, Q.eq(log.id, items.id), {
      whenNotMatched: { values: { id: items.id } as never }
    })).toThrow(/generated column 'id'/)
  })

  test("prepared statements check the chosen insert source and nested lock at execution", async () => {
    const insert = (fromSelect: boolean) => Statement.make({ id: items.id, title: items.title }, (row) =>
      Q.insert(items).pipe(Q.from(fromSelect ? Q.select(row) : Q.values([row]))))
    const lookup = (lock: boolean) => Statement.make({ id: items.id }, ({ id }) =>
      Q.select({ found: Q.exists(ids.pipe(Q.where(Q.eq(items.id, id)), Q.when(lock, Q.lock("update")))) }))

    await Effect.runPromise(Effect.gen(function*() {
      const db = Sq.Executor.make()
      yield* db.execute(Q.createTable(items))
      yield* db.prepare(insert(true)).execute({ id: 1, title: "first" })
      yield* db.prepare(insert(false)).execute({ id: 2, title: "second" })
      // Simulate untyped callers where only the selected branch is known.
      const find = db.prepare(lookup(false) as never)
      expect(yield* find.execute({ id: 1 })).toEqual([{ found: true }])
      expect(yield* find.execute({ id: 2 })).toEqual([{ found: true }])
      expect(yield* find.execute({ id: 3 })).toEqual([{ found: false }])
      const locked = db.prepare(lookup(true) as never)
      expect(yield* Effect.flip(locked.execute({ id: 1 }))).toMatchObject({
        dialect: "sqlite", feature: "rowLocking"
      })
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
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
