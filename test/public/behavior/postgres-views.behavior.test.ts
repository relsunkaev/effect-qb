import { describe, expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Projection, Query, Statement, Table } from "#standard"
import * as Pg from "#postgres"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { renderView, sameView } from "../../../packages/database/src/internal/postgres-view.js"

const app = Pg.Schema.make("AppData", {
  casing: { tables: "snake_case", schemas: "snake_case", columns: "snake_case" }
})
const users = app.table("UserAccount", {
  userId: Column.int(),
  displayName: Column.text(),
  profile: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
})
const select = Query.select({
  name: users.displayName, columns: users.profile, nested: { userId: users.userId }
}).pipe(Query.from(users), Query.where(Query.eq(users.displayName, "it's $1")))
const active = app.view("ActiveUsers", select)
const viewModel = Pg.View.toViewModel(active)
const catalog = (...values: readonly unknown[]) => Pg.Metadata.fromDiscoveredValues(values)

describe("PostgreSQL views", () => {
  test("separates table and view metadata and quotes literal data only once", () => {
    const schema = catalog(active, users)
    expect(schema.tables.map(({ name }) => name)).toEqual(["user_account"])
    expect(schema.views).toEqual([{
      kind: "view", name: "active_users", schemaName: "app_data", materialized: false,
      dependencies: [{ schemaName: "app_data", name: "user_account" }],
      sql: 'select "user_account"."display_name" as "name", "user_account"."profile" as "columns", ' +
        '"user_account"."user_id" as "nested__userId" from "app_data"."user_account" ' +
        `where ("user_account"."display_name" = 'it''s $1')`
    }])
    expect(Pg.Metadata.isTableDefinition(active)).toBe(false)
    expect(Pg.Metadata.isViewDefinition(active)).toBe(true)
    expect(renderView(viewModel)).toContain("Pg.View.fromSql(")
  })

  test("keeps nested aliases, whole-column codecs, and stored JSON field types", () => {
    const read = Query.select({
      label: active.name, id: active.nested.userId, data: active.columns, count: active.columns.count
    }).pipe(Query.from(active))
    const rendered = Pg.Renderer.make().render(read)
    expect(rendered.sql).toContain('"active_users"."nested__userId" as "id"')
    expect(rendered.sql).toContain('from "app_data"."active_users"')
    expect(rendered.params).toEqual(["count"])
    expect(Projection.compile(read).decode(rendered, {
      label: "it's $1", id: 1, data: { count: "42" }, count: "42"
    })).toEqual({ label: "it's $1", id: 1, data: { count: 42 }, count: "42" })
  })

  test("source metadata rejects conflicting tables and views after applying casing", () => {
    expect(() => catalog(active, app.view("active_users", select))).toThrow(/Duplicate discovered view/)
    expect(() => catalog(users, app.view("UserAccount", select))).toThrow(/app_data.user_account/)
  })

  test("driver-specific SQL and decoding apply once, when reading the view", () => {
    const mapped = Table.make("mapped", {
      name: Column.text().pipe(Column.driverValueMapping({
        selectSql: sql => `upper(${sql})`,
        fromDriver: value => `decoded ${value}`
      }))
    })
    const view = Pg.View.make("labels", Query.select({ name: mapped.name }).pipe(Query.from(mapped)))
    expect(Pg.View.toViewModel(view).sql).toBe('select "mapped"."name" as "name" from "mapped"')
    const read = Query.select({ name: view.name }).pipe(Query.from(view))
    const rendered = Pg.Renderer.make().render(read)
    expect(rendered.sql).toBe('select upper("labels"."name") as "name" from "labels"')
    expect(Projection.compile(read).decode(rendered, { name: "TEST" })).toEqual({ name: "decoded TEST" })
  })

  test("rejects writes, locking, incomplete reads, named inputs and truncated identifiers", () => {
    expect(() => Pg.View.make("incomplete", Query.select({ id: users.userId }) as never)).toThrow("complete read-only")
    const next = Query.select({ id: Pg.Function.nextVal(Pg.sequence("ids")) })
    expect(() => Pg.View.make("sequence", next as never)).toThrow("complete read-only")
    expect(() => Pg.View.make("writes", Query.delete(users) as never)).toThrow("complete read-only")
    expect(() => Pg.View.make("locked", select.pipe(Query.lock("update")) as never)).toThrow("complete read-only")
    const byId = Statement.make({ id: users.userId }, ({ id }) => select.pipe(Query.where(Query.eq(users.userId, id))))
    expect(() => Pg.View.make("bound", byId.plan as never)).toThrow("unbound")
    expect(() => Pg.View.make("é".repeat(32), select)).toThrow("1–63 bytes")
    expect(() => Pg.View.make("pipe_view", Query.select({ pipe: Query.literal(1) }) as never)).toThrow("reserved")
    const fake = Table.make("active_users", { name: Column.text() })
    const forged = active as unknown as typeof fake
    expect(() => Pg.Renderer.make().render(Query.insert(forged) as never)).toThrow("read-only view")
    expect(() => Pg.Renderer.make().render(Query.insert(forged, { name: "added" }))).toThrow("read-only view")
    expect(() => Pg.Renderer.make().render(Query.delete(forged))).toThrow("read-only view")
    expect(() => Pg.Renderer.make().render(Query.update(forged, { name: "renamed" }))).toThrow("read-only view")
    expect(() => Pg.Renderer.make().render(Query.createTable(forged))).toThrow("read-only view")
    expect(() => Pg.Renderer.make().render(Query.dropTable(forged))).toThrow("read-only view")
    expect(() => Pg.Renderer.make().render(Query.createIndex(forged, "name"))).toThrow("read-only view")
    expect(() => Pg.Renderer.make().render(Query.dropIndex(forged, "name"))).toThrow("read-only view")
  })

  test("plans in dependency order and never drops absent views", () => {
    const snapshot = app.view("DailySnapshot", Query.select({ name: active.name }).pipe(Query.from(active)), {
      materialized: true
    })
    const source = catalog(snapshot, active, users)
    const plan = planPostgresSchemaDiff(source, catalog())
    expect(plan.safeChanges.map(change => change.object.name)).toEqual([
      "app_data", "user_account", "active_users", "daily_snapshot"
    ])
    expect(plan.safeChanges.at(-1)?.sql).toContain('create materialized view "app_data"."daily_snapshot" as select')
    expect(plan.safeChanges.at(-1)?.dependencies).toContain(plan.safeChanges.at(-2)!.id)
    expect(planPostgresSchemaDiff(catalog(users), source).changes).toEqual([])
    const changed = catalog(
      Pg.View.fromSql({ ...viewModel, sql: viewModel.sql.replace("it''s $1", "new") }),
      Pg.View.fromSql({ ...Pg.View.toViewModel(snapshot), sql: "select 3 AS id" }), users
    )
    const update = planPostgresSchemaDiff(changed, source)
    expect(update.safeChanges).toEqual([])
    expect(update.manualChanges.map(c => c.object.name)).toContain("daily_snapshot")
    expect(update.unsafeChanges.find(c => c.object.name === "active_users")?.sql)
      .toContain('create or replace view "app_data"."active_users" as select')
  })

  test("normalizes PostgreSQL's redundant projection aliases without weakening string comparison", () => {
    const observed = { ...viewModel, sql: "SELECT user_id FROM app_data.user_account WHERE user_id = 3;" }
    const desired = {
      ...viewModel,
      sql: 'select "user_account"."user_id" as "user_id" from "app_data"."user_account" where ("user_account"."user_id" = 3)'
    }
    expect(sameView(observed, desired)).toBe(true)
    expect(sameView(observed, { ...desired, sql: desired.sql.replace("= 3", "= 4") })).toBe(false)
    const literal = { ...desired, sql: "select 'a' as label" }
    expect(sameView({ ...observed, sql: "select 'a'::text as label" }, literal)).toBe(true)
    expect(sameView({ ...observed, sql: "select 'a'::varchar as label" }, literal)).toBe(false)
    expect(sameView({ ...observed, sql: "select 'a'::app.text as label" }, literal)).toBe(false)
    expect(sameView(
      { ...observed, sql: "select a.y as x from a order by a.x" },
      { ...desired, sql: "select a.y as x from a order by x" }
    )).toBe(false)
    expect(sameView(
      { ...observed, sql: "select 9007199254740992" },
      { ...desired, sql: "select 9007199254740993" }
    )).toBe(false)
    expect(sameView({ ...observed, sql: "select 'a  b'" }, { ...desired, sql: "select 'a b'" })).toBe(false)
  })

  test("raw definitions with multiple statements, parameters or writes require manual review", () => {
    for (const sql of [
      "select 1; delete from users", "update users set id = 2", "select $1",
      "with deleted as (delete from users returning *) select * from deleted",
      "select * from users for update",
      "select distinct on ($1) * from users",
      "select row_number() over (order by $1) from users"
    ]) {
      const view = Pg.View.fromSql({ ...viewModel, sql })
      const plan = planPostgresSchemaDiff(catalog(users, view), catalog(users))
      expect(plan.manualChanges).toHaveLength(1)
      expect(plan.manualChanges[0]?.sql).toBeUndefined()
      expect(plan.safeChanges).toEqual([])
    }
  })
})
