import { describe, expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Analysis, Casing, Column, Fragment, Query as Q, Statement, Table, Type } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Sqlite from "effect-qb/sqlite"

const people = Table.make("people", {
  id: Column.int().pipe(Column.primaryKey),
  name: Column.text()
})
const ids = Q.select({ id: people.id }).pipe(Q.from(people))

describe("query analysis", () => {
  test("each source alias occurs once per scope, including UPDATE FROM", () => {
    const update = Q.update(people, { name: "x" })
    for (const query of [ids.pipe(Q.crossJoin(people) as never), update.pipe(Q.from(people) as never)]) {
      expect(() => Pg.Renderer.make().render(query as never)).toThrow("Duplicate source 'people'")
    }
    expect(Pg.Renderer.make().render(ids.pipe(Q.where(Q.exists(ids)))).sql).toContain("exists")
  })

  test("grouped ORDER BY and HAVING validate columns at the final SQL scope", () => {
    const count = Q.count(people.id)
    const totals = Q.select({ count }).pipe(Q.from(people))
    const renderer = Pg.Renderer.make()
    for (const invalid of [
      totals.pipe(Q.orderBy(people.name)),
      totals.pipe(Q.having(Q.eq(people.name, "a"))),
      totals.pipe(Q.having(Q.gt(count, people.id))),
      Q.select({ above: Q.gt(count, people.id) }).pipe(Q.from(people)),
      ids.pipe(Q.orderBy(count)),
      ids.pipe(Q.having(Q.gt(count, 1)))
    ]) expect(() => renderer.render(invalid as never)).toThrow(/GROUP BY/)
    expect(renderer.render(totals.pipe(Q.having(Q.eq(people.name, "a")), Q.groupBy(people.name))).params)
      .toEqual(["a"])
    expect(renderer.render(ids.pipe(Q.orderBy(count), Q.groupBy(people.id))).sql).toContain("order by count")
  })

  test("grouping follows the SQL scope that owns each correlated column", () => {
    const outer = Table.alias(people, "person")
    const pg = Pg.Renderer.make()
    const count = Q.count(people.id)
    const totals = Q.select({ count }).pipe(Q.from(people))
    const nested = totals.pipe(Q.having(Q.gt(outer.id, 0)))
    expect(pg.render(Q.select({ id: outer.id }).pipe(Q.from(outer), Q.where(Q.exists(nested)))).sql)
      .toContain('having ("person"."id" >')
    expect(() => pg.render(totals.pipe(Pg.Query.distinctOn(people.id)) as never)).toThrow(/GROUP BY/)
    expect(() => pg.render(ids.pipe(Pg.Query.distinctOn(count)) as never)).toThrow(/GROUP BY/)
    const filtered = Q.select({ id: outer.id }).pipe(Q.from(outer), Q.where(Q.eq(people.id, outer.id)))
    expect(() => pg.render(totals.pipe(Q.having(Q.exists(filtered))) as never)).toThrow(/GROUP BY/)
    expect(pg.render(totals.pipe(Q.groupBy(people.id), Q.having(Q.exists(filtered)))).sql).toContain("having exists")
    const current = Q.exists(Q.select({ id: people.id }))
    expect(() => pg.render(totals.pipe(Q.having(current)) as never)).toThrow(/GROUP BY/)
    expect(pg.render(totals.pipe(Q.having(current), Q.groupBy(people.id))).sql).toContain("having exists")
    expect(pg.render(totals.pipe(Q.having(Q.exists(ids)))).sql).toContain("having exists")
    const order = Q.orderBy(Pg.Function.call("coalesce", count, people.id))
    expect(() => pg.render(totals.pipe(order) as never)).toThrow(/GROUP BY/)
    expect(pg.render(totals.pipe(order, Q.groupBy(people.id))).sql).toContain("order by")
  })

  test("DISTINCT ON compares independent windows by function and specification", () => {
    const rank = () => Q.rowNumber({ orderBy: [{ value: people.id }] })
    const plan = ids.pipe(Pg.Query.distinctOn(rank()))
    const pg = Pg.Renderer.make()
    expect(pg.render(plan.pipe(Q.orderBy(rank()))).sql).toContain("distinct on (row_number()")
    const other = Q.rowNumber({ orderBy: [{ value: people.name }] })
    expect(() => pg.render(plan.pipe(Q.orderBy(other)))).toThrow(/leftmost/)
  })

  test("ordering requires a complete key of a single table, including when aliased", () => {
    const links = Table.make("links", { ownerId: Column.int(), itemId: Column.int() }).pipe(
      Table.primaryKey((t) => [t.ownerId, t.itemId])
    )
    const alias = Table.alias(links, "mine")
    const partial = Q.select(alias.columns).pipe(Q.from(alias), Q.orderBy(alias.ownerId))
    expect(Q.analyze(ids).deterministicOrdering).toBe(false)
    expect(Q.analyze(ids.pipe(Q.orderBy(people.id))).deterministicOrdering).toBe(true)
    expect(Q.analyze(ids.pipe(Q.orderBy(people.name))).deterministicOrdering).toBe(false)
    expect(Q.analyze(partial).deterministicOrdering).toBe(false)
    expect(Q.analyze(partial.pipe(Q.orderBy(alias.itemId, "desc"))).deterministicOrdering).toBe(true)
    const joined = ids.pipe(Q.leftJoin(links, Q.eq(links.ownerId, people.id)), Q.orderBy(people.id))
    expect(Q.analyze(joined).deterministicOrdering).toBe(false)
  })

  test("exposes immutable analysis snapshots without freezing the input plan", () => {
    const report = Q.analyze(ids)
    expect(Object.isFrozen(report)).toBe(true)
    expect(Object.isFrozen(report.tables)).toBe(true)
    expect(Object.isFrozen(report.tables[0])).toBe(true)
    expect(Object.isFrozen(report.dependencies[0])).toBe(true)
    const deletion = Q.analyze(Q.delete(people))
    expect(Object.isFrozen(deletion.unboundedMutations[0]!.tables)).toBe(true)
    expect(ids.pipe(Q.orderBy(people.id))).toBeDefined()
  })

  test("detects writes inside predicate subqueries without exposing values", () => {
    const changed = Q.insert(people, { id: 7, name: "private payload" }).pipe(
      Q.returning({ id: people.id }),
      Q.with("changed")
    )
    const nested = Q.select({ id: changed.id }).pipe(Q.from(changed))
    const plan = ids.pipe(Q.where(Q.exists(nested)))

    const result = Q.analyze(plan)
    expect(Analysis.hasWriteCapability(plan)).toBe(true)
    expect(Analysis.hasWriteCapability(result)).toBe(true)
    expect(result).toMatchObject({
      statement: "select", reads: ["people"], writes: ["people"],
      capabilities: ["read", "write"], ctes: ["changed"], dialects: ["postgres"],
      requirements: ["modifyingCte", "returning"], parameters: 2
    })
    const events: unknown[] = []
    Q.visit(plan, {
      statement: (e) => events.push(e),
      mutation: (e) => events.push(e),
      parameter: (e) => events.push(e)
    })
    expect(events).toEqual([
      { statement: "select", scope: 0 },
      { statement: "select", scope: 1 },
      { statement: "insert", scope: 2 },
      { statement: "insert", scope: 2 },
      { scope: 2 }, { scope: 2 }
    ])
    expect(JSON.stringify([events, result])).not.toContain("private payload")
  })

  test("resolves correlated aliases to their declaring scope and identifies incomplete plans", () => {
    const outer = Table.alias(people, "outer_person")
    const inner = Table.alias(people, "inner_person")
    const child = Q.select({ id: inner.id }).pipe(Q.from(inner), Q.where(Q.eq(inner.id, outer.id)))
    const plan = Q.select({ id: outer.id, found: Q.exists(child) }).pipe(Q.from(outer))
    expect(Analysis.dependencies(plan)).toEqual([
      { scope: 0, sourceScope: 0, source: "outer_person", column: "id" },
      { scope: 1, sourceScope: 1, source: "inner_person", column: "id" },
      { scope: 1, sourceScope: 1, source: "inner_person", column: "id" },
      { scope: 1, sourceScope: 0, source: "outer_person", column: "id" }
    ])
    expect(Analysis.dependencies(child).at(-1)?.sourceScope).toBeUndefined()
    expect(Analysis.tables(plan).map(({ alias }) => alias)).toEqual(["outer_person", "inner_person"])
    expect(Q.analyze(plan).reads).toEqual(["people"])
  })

  test("JOIN predicates see the current and preceding sources, including through subqueries", () => {
    const earlier = Table.alias(people, "earlier")
    const later = Table.alias(people, "later")
    const match = Q.eq(people.id, earlier.id)
    const forward = Q.eq(people.id, later.id)
    const exists = Q.exists(Q.select({ id: later.id }))
    for (const on of [forward, exists]) {
      const invalid = ids.pipe(Q.leftJoin(earlier, on), Q.innerJoin(later, match))
      expect(Analysis.dependencies(invalid)).toContainEqual(expect.objectContaining({
        source: "later", column: "id", sourceScope: undefined
      }))
      for (const renderer of [Pg.Renderer.make(), Mysql.Renderer.make(), Sqlite.Renderer.make()]) {
        expect(() => renderer.render(invalid as never)).toThrow("Unbound source 'later'")
      }
    }
    const valid = ids.pipe(Q.leftJoin(earlier, match), Q.innerJoin(later, Q.eq(earlier.id, later.id)))
    expect(Analysis.dependencies(valid).every(d => d.sourceScope === 0)).toBe(true)
    expect(Pg.Renderer.make().render(valid).sql).toContain('inner join "people" as "later"')
  })

  test("records each CTE definition once per owner, including recursive and sibling scopes", () => {
    const shared = ids.pipe(Q.where(Q.eq(people.name, "A")), Q.withRecursive("active"))
    const child = Q.select({ id: shared.id }).pipe(Q.from(shared))
    const plan = Q.select({ id: shared.id, found: Q.exists(child) }).pipe(Q.from(shared))
    const ctes: unknown[] = []
    Q.visit(plan, { cte: (cte) => ctes.push(cte) })
    expect(ctes).toEqual([{ scope: 0, name: "active", recursive: true }])
    expect(Analysis.parameters(plan)).toBe(1)
    const other = ids.pipe(Q.where(Q.eq(people.name, "B")), Q.with("active"))
    const sibling = Q.select({ id: other.id }).pipe(Q.from(other))
    expect(Q.analyze(Q.unionAll(child, sibling))).toMatchObject({
      ctes: ["active", "active"], parameters: 2, requirements: []
    })
  })

  test("shared writable CTEs execute once at the root even under sibling subqueries", () => {
    const added = Q.insert(people, { id: 1, name: "new" }).pipe(Q.returning({ id: people.id }), Q.with("added"))
    const child = Q.select({ id: added.id }).pipe(Q.from(added))
    const plan = Q.select({ first: Q.exists(child), second: Q.exists(child) })
    const owners: number[] = []
    Q.visit(plan, { cte: ({ scope }) => owners.push(scope) })
    expect(owners).toEqual([0])
    const rendered = Pg.Renderer.make().render(plan)
    expect(rendered.sql.match(/insert into/g)).toHaveLength(1)
    expect(Q.analyze(plan)).toMatchObject({ ctes: ["added"], parameters: rendered.params.length })
  })

  test("preserves physical and logical names and reports result origins without codecs", () => {
    const schema = Pg.Schema.make("AuditSchema").pipe(Casing.withCasing("snake_case"))
    const log = schema.table("UserLog", { userId: Column.int() })
    const audit = Table.alias(log, "entries")
    const plan = Q.select({ user: { id: audit.userId } }).pipe(Q.from(audit))
    expect(Q.analyze(plan).reads).toEqual(["AuditSchema.UserLog"])
    expect(Q.analyze(Q.delete(log)).unboundedMutations).toEqual([{ statement: "delete", tables: ["AuditSchema.UserLog"] }])
    expect(Analysis.tables(plan)).toEqual([{
      scope: 0, name: "UserLog", schemaName: "AuditSchema", alias: "entries", access: "read",
      physicalSchemaName: "audit_schema", physicalName: "user_log"
    }])
    expect(Analysis.projections(plan)).toEqual([{
      alias: "user__id", path: ["user", "id"], databaseType: "int", nullability: "never",
      origin: { kind: "column", tableName: "entries", columnName: "userId" }
    }])
  })

  test("counts repeated bind occurrences, keeps opaque SQL distinct from structured extensions", () => {
    const statement = Statement.make({ name: Column.text() }, ({ name }) => {
      const opaque = Fragment.expression({
        dbType: Type.text(), schema: Schema.String, nullability: "never"
      })`coalesce(${people.name}, ${name})`
      return Q.select({ opaque, name }).pipe(Q.from(people))
    })
    const inputs: unknown[] = []
    Q.visit(statement.plan, { parameter: (event) => inputs.push(event) })
    expect(inputs).toEqual([{ scope: 0, name: "name" }, { scope: 0, name: "name" }])
    expect(Q.analyze(statement.plan)).toMatchObject({ parameters: 2, opaque: true })
    expect(Q.analyze(ids.pipe(Q.where(Trigram.matches(people.name, "word"))))).toMatchObject({
      dialects: ["postgres"], extensions: ["pg_trgm"], opaque: false, parameters: 1
    })
  })

  test("includes extensions in defaults and resolved inline CHECKs without visiting DDL literal values", () => {
    const docs = Table.make("docs", {
      id: Column.uuid().pipe(Column.default(Pg.Function.uuidGenerateV4())),
      data: Pg.Column.jsonb(Schema.Struct({ quantity: Schema.NumberFromString })).pipe(Pg.Column.checkJsonSchema())
    })
    expect(Q.analyze(Q.createTable(docs))).toMatchObject({
      capabilities: ["ddl"], writes: ["docs"], reads: [], dialects: ["postgres"],
      extensions: ["uuid-ossp", "pg_jsonschema"], opaque: false, parameters: 0,
      dependencies: [{ scope: 0, sourceScope: 0, source: "docs", column: "data" }]
    })
    expect(Q.analyze(Q.dropTable(docs)).extensions).toEqual([])
  })

  test("finds extensions in nested type witnesses and UNNEST's implicit target casts", () => {
    const ci = Pg.Type.define({ name: "citext", extension: "citext", schema: Schema.String })
    const app = Pg.Schema.make("app")
    const label = app.domain("label", ci.column())
    const docs = app.table("docs", {
      id: Column.int(),
      title: ci.column(),
      tags: label.column().pipe(Pg.Column.array())
    })
    const all = Q.select({ tags: docs.tags }).pipe(Q.from(docs))
    const ids = Q.select({ id: docs.id }).pipe(Q.from(docs))
    const titles = app.table("titles", { title: ci.column() })
    const bulk = Q.insert(titles).pipe(Q.from(Q.unnest({ title: ["a", "b"] }, "entries")))
    expect(Q.analyze(all).extensions).toEqual(["citext"])
    expect(Q.analyze(ids).extensions).toEqual([])
    expect(Q.analyze(Q.createTable(docs)).extensions).toEqual(["citext"])
    expect(Q.analyze(bulk).extensions).toEqual(["citext"])
    expect(Pg.Renderer.make().render(bulk).sql).toContain("as citext[]")
  })

  test("advancing a PostgreSQL sequence writes on SELECT but defining a default does not execute it", () => {
    const sequence = Pg.Schema.make("audit").sequence("ids")
    const next = Pg.Function.nextVal(sequence)
    const select = Q.select({ id: next })
    expect(Analysis.capabilities(select)).toEqual(["read", "write"])
    expect(Analysis.hasWriteCapability(select)).toBe(true)
    const records = Table.make("records", { id: Pg.Column.int8().pipe(Column.default(next)) })
    expect(Analysis.capabilities(Q.createTable(records))).toEqual(["ddl"])
  })

  test("handles nested side effects in scalar expressions and never treats literal JSON as a query", () => {
    const deleted = Q.delete(people).pipe(Q.returning({ id: people.id }), Q.with("deleted"))
    const child = Q.select({ id: deleted.id }).pipe(Q.from(deleted))
    const nested = Q.select({ data: { found: Q.not(Q.exists(child)) } })
    expect(Q.analyze(nested).unboundedMutations).toEqual([{ statement: "delete", tables: ["people"] }])
    const docs = Table.make("docs", { body: Column.json(Schema.Unknown) })
    const insert = Q.insert(docs, { body: { plan: nested, kind: "exists" } })
    expect(Q.analyze(insert)).toMatchObject({ parameters: 1, writes: ["docs"], ctes: [], unboundedMutations: [] })
  })

  test("marks unfiltered and unconditional writes while respecting false and unknown predicates", () => {
    const remove = Q.delete(people)
    const unconditional = Q.or(Q.eq(people.id, 1), Q.not(Q.orAll([])))
    for (const plan of [
      remove, remove.pipe(Q.where(Q.andAll([]))), remove.pipe(Q.where(unconditional)),
      remove.pipe(Q.where(Q.eq(people.id, people.id))), remove.pipe(Q.where(Q.gt(1, 0))),
      remove.pipe(Q.where(Q.gte(people.id, people.id))), remove.pipe(Q.where(Q.lte(people.id, people.id))),
      remove.pipe(Q.where(Q.not(Q.gt(people.id, people.id)))), remove.pipe(Q.where(Q.not(Q.lt(people.id, people.id)))),
      remove.pipe(Q.where(Q.or(Q.eq(people.id, 3), Q.neq(people.id, 3)))),
      remove.pipe(Q.where(Q.not(Q.isNull(people.id))))
    ]) {
      expect(Q.analyze(plan).unboundedMutations).toEqual([{ statement: "delete", tables: ["people"] }])
    }
    const update = Q.update(people, { name: "changed" })
    expect(Q.analyze(update).unboundedMutations).toEqual([{ statement: "update", tables: ["people"] }])
    expect(Q.analyze(update.pipe(Q.where(Q.orAll([])))).unboundedMutations).toEqual([])
    expect(Q.analyze(update.pipe(Q.where(Q.eq(people.id, 1)))).unboundedMutations).toEqual([])
    const items = Table.make("items", { label: Column.text().pipe(Column.nullable) })
    expect(Q.analyze(Q.delete(items).pipe(Q.where(Q.eq(items.label, items.label)))).unboundedMutations).toEqual([])
    const byLabel = Q.or(Q.eq(items.label, "a"), Q.neq(items.label, "a"))
    expect(Q.analyze(Q.delete(items).pipe(Q.where(byLabel))).unboundedMutations).toEqual([])
    const allLabels = Q.or(Q.isNull(items.label), Q.isNotNull(items.label))
    expect(Q.analyze(Q.delete(items).pipe(Q.where(allLabels))).unboundedMutations).toHaveLength(1)
    expect(Q.analyze(remove.pipe(Q.where(Q.or(Q.eq(people.id, 1), Q.neq(people.id, 2))))).unboundedMutations).toEqual([])
    expect(Q.analyze(Q.truncate(people)).unboundedMutations).toEqual([{ statement: "truncate", tables: ["people"] }])
  })

  test("a marker or constant can enable a whole-table mutation without a row filter", () => {
    const options = { enabled: Column.boolean(), min: Column.int() }
    const remove = Q.delete(people)
    const enabledOnly = Statement.make({ enabled: Column.boolean() }, ({ enabled }) => remove.pipe(Q.where(enabled)))
    const enabledOrId = Statement.make(options, ({ enabled, min }) =>
      remove.pipe(Q.where(Q.or(Q.eq(people.id, min), Q.eq(enabled, true)))))
    const comparison = Statement.make({ min: Column.int() }, ({ min }) => remove.pipe(Q.where(Q.gt(min, 100))))
    const conditional = Statement.make(options, ({ enabled, min }) =>
      remove.pipe(Q.where(Q.and(Q.eq(people.id, min), enabled))))
    const impossible = Statement.make({ enabled: Column.boolean() }, ({ enabled }) =>
      remove.pipe(Q.where(Q.and(enabled, Q.eq(1, 2)))))
    for (const plan of [enabledOnly.plan, enabledOrId.plan, comparison.plan]) {
      expect(Q.analyze(plan).unboundedMutations).toEqual([{ statement: "delete", tables: ["people"] }])
    }
    const nullText = Q.cast(Q.literal(null), Type.text())
    for (const plan of [conditional.plan, impossible.plan, remove.pipe(Q.where(Q.not(Q.eq(nullText, "value"))))]) {
      expect(Q.analyze(plan).unboundedMutations).toEqual([])
    }
  })

  test("SQLite mutation policy blocks an all-row prepared delete and permits filtered writes", async () => {
    const dangerous = Statement.make({ enabled: Column.boolean() }, ({ enabled }) =>
      Q.delete(people).pipe(Q.where(enabled)))
    const byId = Statement.make({ id: Column.int() }, ({ id }) =>
      Q.delete(people).pipe(Q.where(Q.eq(people.id, id))))
    const result = await Effect.runPromise(Effect.gen(function*() {
      const db = Sqlite.Executor.make().pipe(Sqlite.Executor.requireMutationFilter)
      yield* db.execute(Q.createTable(people))
      yield* db.execute(Q.insert(people, { id: 1, name: "a" }))
      yield* db.execute(Q.insert(people, { id: 2, name: "b" }))
      const error = yield* Effect.flip(db.prepare(dangerous).execute({ enabled: true }))
      const sameId = yield* Effect.flip(db.execute(Q.delete(people).pipe(Q.where(Q.gte(people.id, people.id)))))
      yield* db.execute(Q.delete(people).pipe(Q.where(Q.eq(1, 2))))
      const before = yield* db.execute(ids.pipe(Q.orderBy(people.id)))
      yield* db.prepare(byId).execute({ id: 2 })
      return { error, sameId, before, after: yield* db.execute(ids) }
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
    expect(result).toMatchObject({
      error: { _tag: "QueryPolicyError", policy: "requireMutationFilter" },
      sameId: { _tag: "QueryPolicyError", policy: "requireMutationFilter" },
      before: [{ id: 1 }, { id: 2 }], after: [{ id: 1 }]
    })
  })

  test("undeclared generic function calls may hide writes", () => {
    const custom = Pg.Function.call("refresh_data", people.id)
    expect(Q.analyze(Q.select({ custom }).pipe(Q.from(people))).opaque).toBe(true)
    expect(Q.analyze(Q.select({ now: Pg.Function.now() })).opaque).toBe(false)
  })

  test("joined mutations require a filter for every target", async () => {
    const points = Table.make("points", { id: Column.int(), name: Column.text() })
    const update = Q.update(people, { name: points.name }).pipe(Q.from(points))
    const sourceOnly = update.pipe(Q.where(Q.eq(points.id, 1)), Q.returning({ id: people.id }))
    const matched = update.pipe(Q.where(Q.eq(people.id, points.id)), Q.returning({ id: people.id }))
    expect(Q.analyze(sourceOnly).unboundedMutations).toEqual([{ statement: "update", tables: ["people"] }])
    expect(Q.analyze(matched).unboundedMutations).toEqual([])
    const multiple = Mysql.Query.delete([people, points] as const).pipe(Q.where(Q.eq(points.id, 1)))
    expect(Q.analyze(multiple).unboundedMutations).toEqual([{ statement: "delete", tables: ["people"] }])

    const result = await Effect.runPromise(Effect.gen(function*() {
      const db = Sqlite.Executor.make().pipe(Sqlite.Executor.requireMutationFilter)
      yield* db.execute(Q.createTable(people))
      yield* db.execute(Q.createTable(points))
      yield* db.execute(Q.insert(people, { id: 1, name: "a" }))
      yield* db.execute(Q.insert(people, { id: 2, name: "b" }))
      yield* db.execute(Q.insert(points, { id: 1, name: "updated" }))
      const error = yield* Effect.flip(db.execute(sourceOnly))
      const changed = yield* db.execute(matched)
      const rows = yield* db.execute(Q.select({ name: people.name }).pipe(Q.from(people), Q.orderBy(people.id)))
      return { error, changed, rows }
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
    expect(result).toMatchObject({
      error: { _tag: "QueryPolicyError", policy: "requireMutationFilter" },
      changed: [{ id: 1 }], rows: [{ name: "updated" }, { name: "b" }]
    })
  })

  test("visits conflict predicates, excluded values, and table functions", () => {
    const insert = Pg.Query.onConflict("id", {
      update: { name: Q.excluded(people.name) },
      where: Q.neq(people.name, "skip")
    })(Q.insert(people, { id: 11, name: "value" }))
    expect(Q.analyze(insert)).toMatchObject({
      requirements: ["insertConflict", "conflictWhere"], dialects: ["postgres", "sqlite"], parameters: 3,
      dependencies: [
        { scope: 0, sourceScope: 0, source: "excluded", column: "name" },
        { scope: 0, sourceScope: 0, source: "people", column: "name" }
      ]
    })
    const series = Pg.Query.generateSeries(1, 3, 1, "series")
    expect(Q.analyze(Q.select({ n: series.value }).pipe(Q.from(series)))).toMatchObject({
      parameters: 3, dialects: ["postgres"], requirements: ["generateSeries"]
    })
  })

  test("follows assignments, aggregate inputs, set predicates and insert sources", () => {
    const logs = Table.make("logs", { id: Column.int(), name: Column.text() })
    const selection = Q.select({ id: people.id, name: people.name }).pipe(Q.from(people))
    const copy = Q.insert(logs).pipe(Q.from(selection))
    expect(Q.analyze(copy)).toMatchObject({ reads: ["people"], writes: ["logs"], capabilities: ["write", "read"] })
    const bulk = Q.insert(logs).pipe(Q.from(Q.unnest({ id: [1, 2], name: ["a", "b"] }, "records")))
    expect(Analysis.parameters(bulk)).toBe(4)
    const merge = Q.merge(people, logs, Q.eq(people.id, logs.id), {
      whenMatched: { update: { name: logs.name } },
      whenNotMatched: { values: { id: logs.id, name: logs.name } }
    })
    expect(Q.analyze(merge)).toMatchObject({ reads: ["logs"], writes: ["people"], requirements: ["merge"] })
    expect(Analysis.dependencies(merge).map((d) => d.column)).toEqual(["id", "id", "name", "id", "name"])
    const grouped = Q.select({ total: Q.count(people.id) }).pipe(Q.from(people), Q.having(Q.gt(Q.count(people.id), 0)))
    expect(Analysis.parameters(grouped)).toBe(1)
    expect(Analysis.dependencies(grouped)).toHaveLength(2)
    expect(Analysis.requirements(Q.exceptAll(ids, ids))).toEqual(["setAll"])
  })

  test("collects requirements in nested predicates, lock clauses, joins and transactions", () => {
    const matches = ids.pipe(Q.where(Q.regexMatch(people.name, "word")))
    const parent = ids.pipe(Q.where(Q.compareAny(people.id, matches, "eq")))
    expect(Analysis.requirements(parent)).toEqual(["quantifiedComparison", "regex"])
    expect(Analysis.dialects(parent)).toEqual(["postgres", "mysql"])
    const locked = ids.pipe(Q.lock("update"))
    expect(Analysis.capabilities(locked)).toEqual(["read", "locking"])
    expect(Analysis.requirements(locked)).toEqual(["rowLocking"])
    const other = Table.alias(people, "other")
    expect(Analysis.requirements(ids.pipe(Q.rightJoin(other, Q.eq(other.id, people.id))))).toEqual(["rightJoin"])
    const tx = Q.transaction({ isolationLevel: "serializable", readOnly: false })
    expect(Q.analyze(tx)).toMatchObject({
      capabilities: ["transaction"], requirements: ["transactionOptions", "transactionIsolation"], dialects: ["postgres"]
    })
  })
})
