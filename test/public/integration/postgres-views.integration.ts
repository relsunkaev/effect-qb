import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query } from "#standard"
import * as Pg from "#postgres"
import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { runPostgres } from "./helpers.ts"

test("PostgreSQL views round-trip dependencies and decode regular and materialized results", async () => {
  const app = Pg.Schema.make("qb_view_test")
  const records = app.table("records", {
    id: Column.int(),
    status: Column.text(),
    payload: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
  })
  const defineLatest = (label: string) => app.view("latest", Query.select({
    id: records.id,
    fields: { payload: records.payload },
    label: Query.literal(label),
    version: Query.literal(1.5),
    published: Query.literal(new Date("2025-07-01T12:00:00.123Z")),
    missing: Query.literal(null)
  }).pipe(Query.from(records), Query.where(Query.eq(records.status, "active"))))
  const latest = defineLatest("live")
  const snapshot = app.view("snapshot", Query.select({
    id: latest.id, payload: latest.fields.payload
  }).pipe(Query.from(latest)), { materialized: true })
  const source = Pg.Metadata.fromDiscoveredValues([snapshot, latest, records])
  const executor = Pg.Executor.make()

  await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const introspect = introspectPostgresSchema({ schemas: [app.schemaName] })
    const first = planPostgresSchemaDiff(source, yield* introspect)
    expect(first.safeChanges.map(change => change.kind)).toEqual([
      "createSchema", "createTable", "createView", "createView"
    ])
    for (const change of first.safeChanges) yield* sql.unsafe(change.sql!)
    yield* sql.unsafe("create view qb_view_test.unmanaged as select 1 as id")
    yield* Pg.Executor.insertMany(records, [
      { id: 1, status: "draft", payload: { count: 5 } },
      { id: 2, status: "active", payload: { count: 42 } }
    ])
    const current = Query.select({
      id: latest.id, label: latest.label, version: latest.version, missing: latest.missing,
      payload: latest.fields.payload, raw: latest.fields.payload.count
    }).pipe(Query.from(latest))
    expect(yield* executor.execute(current)).toEqual([{
      id: 2, label: "live", version: 1.5, missing: null, payload: { count: 42 }, raw: "42"
    }])
    const cached = Query.select({ id: snapshot.id, payload: snapshot.payload }).pipe(Query.from(snapshot))
    expect(yield* executor.execute(cached)).toEqual([])
    yield* sql.unsafe("refresh materialized view qb_view_test.snapshot")
    expect(yield* executor.execute(cached)).toEqual([{ id: 2, payload: { count: 42 } }])

    const observed = yield* introspect
    expect(observed.views?.map(view => [view.name, view.materialized, view.dependencies])).toEqual([
      ["latest", false, [{ schemaName: "qb_view_test", name: "records" }]],
      ["snapshot", true, [{ schemaName: "qb_view_test", name: "latest" }]],
      ["unmanaged", false, []]
    ])
    expect(planPostgresSchemaDiff(source, observed).changes).toEqual([])
    const filtered = yield* introspectPostgresSchema({ schemas: [app.schemaName], tables: ["latest"] })
    expect(filtered.tables).toEqual([])
    expect(filtered.views?.map(view => view.name)).toEqual(["latest"])
    const revision = defineLatest("published")
    const changed = Pg.Metadata.fromDiscoveredValues([snapshot, revision, records])
    const replace = planPostgresSchemaDiff(changed, observed)
    expect(replace.safeChanges).toEqual([])
    expect(replace.unsafeChanges.map(change => change.kind)).toEqual(["replaceView"])
    yield* sql.unsafe(replace.unsafeChanges[0]!.sql!)
    const labels = Query.select({ label: revision.label }).pipe(Query.from(revision))
    expect(yield* executor.execute(labels)).toEqual([{ label: "published" }])
    expect(planPostgresSchemaDiff(changed, yield* introspect).changes).toEqual([])
    yield* sql.unsafe("drop schema qb_view_test cascade")
  })))
})
