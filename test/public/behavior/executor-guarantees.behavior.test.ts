import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { Column, Executor, Query as Q, Statement, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Sq from "#sqlite"
import { unsafeNever } from "../../helpers/unsafe.ts"

const users = Table.make("users", { id: Column.int(), name: Column.text() })
const read = Q.select({ id: users.id }).pipe(Q.from(users))
const add = Q.insert(users, { id: 1, name: "Ada" })
const client = () => SqliteClient.layer({ filename: ":memory:", disableWAL: true })

test("EXPLAIN validates the options of each rendered dialect", () => {
  const query = My.Renderer.make().render(read)
  expect(Executor.explainQuery(query, { format: "json" }).sql).toStartWith("explain format=json ")
  expect(() => Executor.explainQuery(query, unsafeNever({ format: "json", analyze: true }))).toThrow("MySQL EXPLAIN")
  const lite = Sq.Renderer.make().render(read)
  expect(Executor.explainQuery(lite, { format: "text" }).sql).toStartWith("explain query plan ")
  expect(() => Executor.explainQuery(lite, unsafeNever({ format: "json" }))).toThrow("SQLite EXPLAIN")
  const pg = Pg.Renderer.make().render(read)
  expect(Executor.explainQuery(pg, { format: "json", analyze: true }).sql).toStartWith("explain (analyze true, format json)")
})

test("explicit renderers own all value mappings", () => {
  const valueMappings = { text: { fromDriver: String } }
  const options = (renderer: unknown) => unsafeNever({ renderer, valueMappings })
  expect(() => Pg.Executor.make(options(Pg.Renderer.make()))).toThrow("explicit renderer")
  expect(() => My.Executor.make(options(My.Renderer.make()))).toThrow("explicit renderer")
  expect(() => Sq.Executor.make(options(Sq.Renderer.make()))).toThrow("explicit renderer")
})

test("a checked client uses SQLite for ordinary, prepared and streaming operations", async () => {
  const db = Sq.Executor.fromClient().pipe(Executor.requireMutationFilter)
  expect(db.streaming).toBe("buffered")
  const result = await Effect.runPromise(Effect.gen(function*() {
    expect(yield* db.executeResult(Q.createTable(users))).toEqual({ rows: [] })
    expect(yield* db.prepare(add).executeResult).toEqual({ rows: [] })
    const purge = Q.delete(users)
    const plan = Sq.Compiler.compile(purge)
    const blocked = yield* Effect.flip(db.execute(unsafeNever(plan.bind())))
    expect(blocked._tag).toBe("QueryPolicyError")
    const rows = yield* Stream.runCollect(db.stream(read))
    yield* db.execute(purge.pipe(Q.allowAllRows))
    expect(yield* db.execute(read)).toEqual([])
    return rows
  }).pipe(Effect.provide(Sq.Executor.clientLayer()), Effect.provide(client())))
  expect(result).toEqual([{ id: 1 }])
  expect(await Effect.runPromise(Sq.Transaction.run(tx => Effect.succeed(tx.streaming))
    .pipe(Effect.provide(client())))).toBe("buffered")
})

test("a SQLite layer cannot masquerade as a checked PostgreSQL or MySQL connection", async () => {
  const pg = Pg.Executor.fromClient()
  const mysql = My.Executor.fromClient()
  expect(pg.streaming).toBe("incremental")
  expect(mysql.streaming).toBe("incremental")
  const wrongPg = pg.execute(read).pipe(Effect.provide(Pg.Executor.clientLayer()), Effect.provide(client()))
  const wrongMy = mysql.execute(read).pipe(Effect.provide(My.Executor.clientLayer()), Effect.provide(client()))
  expect(await Effect.runPromise(Effect.flip(wrongPg))).toEqual({
    _tag: "ClientMismatch", expected: "postgres", driver: "sqlite-bun"
  })
  expect(await Effect.runPromise(Effect.flip(wrongMy))).toEqual({
    _tag: "ClientMismatch", expected: "mysql", driver: "sqlite-bun"
  })
})

test("checked raw mappings convert stored values and normalized mappings only encode", () => {
  const params: unknown[] = []
  const driver = Pg.Executor.driver(query => {
    params.push(...query.params)
    return Effect.succeed([{ text: query.params[0] }])
  })
  const statement = Statement.make({ text: Column.text() }, ({ text }) => Q.select({ text }))
  const valueMappings = Pg.Executor.valueMappings({
    text: { fromDriver: n => String(n).toLowerCase(), toDriver: n => n.toUpperCase() }
  })
  const raw = Pg.Executor.make({ driver, valueMappings })
  expect(raw.streaming).toBe("buffered")
  expect(Effect.runSync(raw.prepare(statement).execute({ text: "Ada" }))).toEqual([{ text: "ada" }])
  const normalized = Pg.Executor.make({
    driver, driverMode: "normalized",
    valueMappings: Pg.Executor.valueMappings({ text: { toDriver: n => n.trim() } }, "normalized")
  })
  expect(Effect.runSync(normalized.prepare(statement).execute({ text: " Ada " }))).toEqual([{ text: "Ada" }])
  const compiled = Pg.Compiler.compile(statement, Pg.Renderer.make({ valueMappings }))
  expect(Effect.runSync(Effect.flip(normalized.prepare(compiled).execute({ text: "Ada" })))).toMatchObject({
    _tag: "QueryRenderError"
  })
  expect(params).toEqual(["ADA", "Ada"])
  expect(() => Pg.Executor.valueMappings(unsafeNever(valueMappings), "normalized")).toThrow("bypass fromDriver")
})

test("precise errors identify the offending statement key and projection path", () => {
  const db = Pg.Executor.make({ driver: Pg.Executor.driver(() => Effect.succeed([{}])) })
    .pipe(Pg.Executor.preciseErrors)
  const select = Statement.make({ name: users.name }, ({ name }) =>
    Q.select({ person: { id: users.id } }).pipe(Q.from(users), Q.where(Q.eq(users.name, name))))
  const prepared = db.prepare(select)
  expect(Effect.runSync(Effect.flip(prepared.execute(unsafeNever({}))))).toMatchObject({
    _tag: "ParameterEncodingError", parameter: "name", reason: "missing"
  })
  expect(Effect.runSync(Effect.flip(prepared.execute({ name: "Ada" })))).toMatchObject({
    _tag: "RowDecodeError", projection: { path: ["person", "id"] }
  })
})

test("a custom driver retains its metadata and stream contract through preparation", () => {
  const driver = Sq.Executor.driver({
    streaming: "cursor",
    execute: () => Effect.succeed([]),
    stream: () => Stream.make({ id: 2 }),
    executeResult: () => Effect.succeed({ rows: [], affectedRows: 1, insertId: 7n })
  })
  expect(() => Executor.fromDriver(Sq.Renderer.make(), unsafeNever({ ...driver, streaming: "custom" })))
    .toThrow("Unknown driver streaming mode")
  const db = Sq.Executor.make({ driver }).pipe(Executor.withPolicy(() => true))
  expect(db.streaming).toBe("cursor")
  expect(Effect.runSync(db.prepare(add).executeResult)).toEqual({ rows: [], affectedRows: 1, insertId: 7n })
  expect(Effect.runSync(Stream.runCollect(db.stream(read)))).toEqual([{ id: 2 }])
})
