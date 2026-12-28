import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Cast, Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { executePostgresScript } from "../../../packages/database/src/internal/postgres-script.js"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL domains round-trip defaults, validation, JSONB codecs, casts and reversible alterations", async () => {
  const app = Pg.Schema.make("qb_domain_test")
  const positive = (lower: number, fallback: number) => app.domain("Positive",
    Column.int().pipe(Column.default(Query.literal(fallback))), value => Query.gt(value, lower))
  const payload = app.domain("payload", Pg.Column.jsonb(Schema.Struct({ quantity: Schema.NumberFromString })))
  const type = positive(0, 5)
  const items = app.table("items", { amount: type.column(), payload: payload.column() })
  const desired = Pg.Metadata.fromDiscoveredValues([items])
  const executor = Pg.Executor.make()
  const introspect = introspectPostgresSchema({ schemas: [app.schemaName] })
  await withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const create = planPostgresSchemaDiff(desired, yield* introspect)
    expect(create.safeChanges.map(change => change.kind)).toEqual([
      "createSchema", "createDomain", "createDomain", "createTable"
    ])
    for (const change of create.safeChanges) yield* sql.unsafe(change.sql!)
    const observed = yield* introspect
    expect(planPostgresSchemaDiff(desired, observed).changes).toEqual([])

    yield* executor.execute(Query.insert(items, { payload: { quantity: 42 } }))
    const select = Query.select({
      amount: items.amount, cast: Cast.to(3, type.type()), payload: items.payload, raw: items.payload.quantity
    }).pipe(Query.from(items))
    expect(yield* executor.execute(select)).toEqual([{ amount: 5, cast: 3, payload: { quantity: 42 }, raw: "42" }])
    const failure = yield* Effect.flip(sql.withTransaction(executor.execute(Query.insert(items, {
      amount: -1, payload: { quantity: 4 }
    }))))
    expect(failure).toMatchObject({ condition: "check_violation" })

    const updated = Pg.Metadata.fromDiscoveredValues([
      app.table("items", { amount: positive(2, 8).column(), payload: payload.column() })
    ])
    const alter = planPostgresSchemaDiff(updated, yield* introspect)
    expect(alter.changes.map(change => change.kind)).toEqual(["alterDomain"])
    yield* executePostgresScript(alter.changes[0]!.sql!)
    expect(planPostgresSchemaDiff(updated, yield* introspect).changes).toEqual([])
    yield* executePostgresScript(alter.changes[0]!.rollbackSql!)
    expect(planPostgresSchemaDiff(desired, yield* introspect).changes).toEqual([])
    yield* sql.unsafe("drop schema qb_domain_test cascade")
  }))))
})

test("PostgreSQL introspection includes standalone enums and resolves references outside a table filter", async () => {
  const types = Pg.Schema.make("qb_shared_types")
  const state = types.enum("state", ["new", "done"])
  const source = Pg.Metadata.fromDiscoveredValues([state])
  await withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const catalog = introspectPostgresSchema({ schemas: [types.schemaName] })
    for (const change of planPostgresSchemaDiff(source, yield* catalog).safeChanges) {
      yield* sql.unsafe(change.sql!)
    }
    expect(planPostgresSchemaDiff(source, yield* catalog).changes).toEqual([])
    yield* sql.unsafe("create domain qb_shared_types.job_state as qb_shared_types.state")
    yield* sql.unsafe("create domain qb_shared_types.states as qb_shared_types.state[]")
    yield* sql.unsafe("create schema qb_domain_clients")
    yield* sql.unsafe('create table qb_shared_types.parent (region int, id int, primary key (region, id))')
    yield* sql.unsafe(`create table qb_domain_clients.child (
      state qb_shared_types.job_state, history qb_shared_types.states, changes qb_shared_types.job_state[],
      parent_id int, region_id int,
      foreign key (region_id, parent_id) references qb_shared_types.parent (region, id)
    )`)
    const observed = yield* introspectPostgresSchema({ schemas: ["qb_domain_clients"], tables: ["child"] })
    expect(observed.tables.map(table => table.name)).toEqual(["child"])
    expect(observed.enums.map(type => type.name)).toEqual(["state"])
    expect(observed.domains?.map(type => [type.name, type.baseType])).toEqual([
      ["job_state", "qb_shared_types.state"], ["states", "qb_shared_types.state[]"]
    ])
    expect(observed.tables[0]?.columns[2]?.ddlType).toBe("qb_shared_types.job_state[]")
    const key = observed.tables[0]?.options.find(option => option.kind === "foreignKey")
    expect(key?.references()).toEqual({ tableName: "parent", schemaName: "qb_shared_types", columns: ["region", "id"] })
    yield* sql.unsafe("drop schema qb_domain_clients cascade")
    yield* sql.unsafe("drop schema qb_shared_types cascade")
  }))))
})
