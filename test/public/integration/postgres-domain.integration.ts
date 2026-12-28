import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Cast, Column, Json, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { executePostgresScript } from "../../../packages/database/src/internal/postgres-script.js"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("pg_jsonschema enforces the encoded JSONB domain across clients and survives introspection", async () => {
  const app = Pg.Schema.make("qb_json_domain")
  const codec = Schema.Struct({ quantity: Schema.NumberFromString })
  const payload = app.domain("payload", Pg.Column.jsonb(codec).pipe(
    Pg.Column.checkJsonSchema({ extensionSchema: "qb_json_checks" })
  ))
  const orders = app.table("orders", { payload: payload.column() })
  const digits = app.domain("digits", Pg.Column.jsonb(codec), value => Pg.Jsonb.matchesSchema(value, {
    type: "object",
    required: ["quantity"],
    properties: { quantity: { type: "string", pattern: "^[0-9]+$" } }
  }, { extensionSchema: "qb_json_checks" }))
  const model = Pg.Metadata.fromDiscoveredValues([orders, digits])
  const inspect = introspectPostgresSchema({ schemas: [app.schemaName] })
  await withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_json_checks")
    yield* sql.unsafe("create extension pg_jsonschema with schema qb_json_checks")
    const plan = planPostgresSchemaDiff(model, yield* inspect)
    for (const change of plan.safeChanges) yield* executePostgresScript(change.sql)
    const executor = Pg.Executor.make()
    yield* executor.execute(Query.insert(orders, { payload: { quantity: 42 } }))
    const rows = yield* executor.execute(Query.select({
      decoded: orders.payload,
      stored: orders.payload.quantity
    }).pipe(Query.from(orders)))
    expect(rows).toEqual([{ decoded: { quantity: 42 }, stored: "42" }])
    // Bypass the column codec to exercise PostgreSQL's own constraint.
    const invalid = yield* Effect.flip(sql.withTransaction(
      sql.unsafe(`insert into qb_json_domain.orders values ('{"quantity":42}')`)
    ))
    expect(Pg.Errors.normalizePostgresDriverError(invalid)).toMatchObject({
      condition: "check_violation", constraintName: "payload_json_schema_check"
    })
    // NumberFromString's generated JSON Schema describes a string. The Effect
    // decoder performs the numeric conversion when the whole column is read.
    yield* sql.unsafe(`insert into qb_json_domain.orders values ('{"quantity":"abc"}')`)
    const decoded = yield* executor.execute(Query.select({ decoded: orders.payload }).pipe(
      Query.from(orders), Query.where(Query.eq(orders.payload.quantity.pipe(Json.text), "abc"))
    ))
    expect(decoded).toEqual([{ decoded: { quantity: NaN } }])
    const notDigits = yield* Effect.flip(sql.withTransaction(
      sql.unsafe(`select '{"quantity":"abc"}'::qb_json_domain.digits`)
    ))
    expect(Pg.Errors.normalizePostgresDriverError(notDigits)).toMatchObject({
      condition: "check_violation", constraintName: "digits_check"
    })
    expect(planPostgresSchemaDiff(model, yield* inspect).changes).toEqual([])
    yield* sql.unsafe("drop schema qb_json_domain cascade")
    yield* sql.unsafe("drop schema qb_json_checks cascade")
  }))))
})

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
