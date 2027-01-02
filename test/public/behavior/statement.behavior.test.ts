import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Column, Json, Query, Statement, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Sq from "#sqlite"

const records = Table.make("records", {
  id: Column.int().pipe(Column.primaryKey),
  data: Column.json(Schema.Struct({ count: Schema.NumberFromString })),
  label: Column.text().pipe(Column.nullable)
})

const insert = Statement.make({ id: records.id, data: records.data, label: records.label },
  (fields) => Query.insert(records, fields))
const read = Statement.make({ id: records.id }, ({ id }) =>
  Query.select({ data: records.data, label: records.label }).pipe(
    Query.from(records), Query.where(Query.eq(records.id, id))
  ))

test("compiled insert and prepared reads keep each invocation's bind values and codecs", async () => {
  const result = await Effect.runPromise(Effect.gen(function*() {
    const executor = Sq.Executor.make()
    yield* executor.execute(Query.createTable(records))
    const write = Sq.Compiler.compile(insert)
    const first = write.bind({ id: 1, data: { count: 3 }, label: null })
    const second = yield* write.bindEffect({ id: 2, data: { count: 4 }, label: "second" })
    expect(first.params).toEqual([1, '{"count":"3"}', null])
    expect(second.params).toEqual([2, '{"count":"4"}', "second"])
    yield* executor.execute(first)
    yield* executor.execute(second)

    const find = executor.prepare(read)
    const dynamic = executor.prepare(Statement.make({ max: Column.int(), suffix: Column.text() }, ({ max, suffix }) =>
      Query.select({ suffix, id: records.id }).pipe(
        Query.from(records), Query.orderBy(records.id), Query.limit(max)
      )))
    expect(yield* dynamic.execute({ max: 1, suffix: "a" })).toEqual([{ id: 1, suffix: "a" }])
    expect(yield* dynamic.execute({ suffix: "b", max: 2 })).toEqual([{ id: 1, suffix: "b" }, { id: 2, suffix: "b" }])
    const compiled = yield* Sq.Compiler.compileEffect(read)
    const prepared = executor.prepare(compiled)
    return yield* Effect.all([
      find.execute({ id: 2 }),
      prepared.execute({ id: 1 }),
      Stream.runCollect(find.stream({ id: 2 })),
      executor.execute(compiled.bind({ id: 3 }))
    ], { concurrency: "unbounded" })
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
  expect(result).toEqual([
    [{ data: { count: 4 }, label: "second" }],
    [{ data: { count: 3 }, label: null }],
    [{ data: { count: 4 }, label: "second" }],
    []
  ])
})

test("a compiled statement renders once, encodes repeated parameters once per bind and keeps static slots", () => {
  let encoded = 0
  let rendered = 0
  const mapped = Column.text().pipe(Column.driverValueMapping({
    toDriver(value) {
      encoded++
      return `db:${value}`
    }
  }))
  const statement = Statement.make({ key: mapped }, ({ key }) =>
    Query.select({ a: key, b: Query.literal("fixed"), c: key }))
  const renderer = Sq.Renderer.make()
  const compiled = Sq.Compiler.compile(statement, {
    dialect: renderer.dialect,
    render(plan) {
      rendered++
      return renderer.render(plan)
    }
  })
  const first = compiled.bind({ key: "one" })
  const second = compiled.bind({ key: "two" })
  expect(Statement.isStatement(statement)).toBeTrue()
  expect(Sq.Compiler.isCompiledStatement(compiled)).toBeTrue()
  expect(Sq.Compiler.isBoundQuery(first)).toBeTrue()
  expect(compiled.parameterNames).toEqual(["key"])
  expect(compiled.parameterCount).toBe(3)
  expect(compiled.parameterized).toBeTrue()
  expect(first.sql).toBe(second.sql)
  expect(first.projection).toBe(second.projection)
  expect(first.params).toEqual(["db:one", "fixed", "db:one"])
  expect(second.params).toEqual(["db:two", "fixed", "db:two"])
  expect(rendered).toBe(1)
  expect(encoded).toBe(2)
})

test("binding uses dialect transport, transformed values and configured driver mappings", () => {
  const statement = Statement.make({
    date: Column.date().pipe(Column.schema(Schema.DateFromString)),
    flag: Column.boolean(),
    label: Column.text()
  }, ({ date, flag, label }) => Query.select({ flag, date, label }))
  const input = { date: new Date("2025-05-20T00:00:00Z"), flag: true, label: "hi" }
  expect(Pg.Compiler.compile(statement).bind(input).params).toEqual([true, "2025-05-20", "hi"])
  expect(My.Compiler.compile(statement).bind(input).params).toEqual([true, "2025-05-20", "hi"])
  const sqlite = Sq.Renderer.make({ valueMappings: { text: { toDriver: (v) => String(v).toUpperCase() } } })
  expect(Sq.Compiler.compile(statement, sqlite).bind(input).params).toEqual([1, "2025-05-20", "HI"])
  const plain = Sq.Compiler.compile(Query.select({ answer: Query.literal(42) }))
  expect(plain.parameterized).toBeFalse()
  expect(plain.bind().params).toEqual([42])
})

test("SQL and JSON uses of the same parameter preserve JSON scalar transport", () => {
  let calls = 0
  const mapped = Column.text().pipe(Column.driverValueMapping({
    toDriver(value) {
      calls++
      return value
    }
  }))
  const statement = Statement.make({ flag: Column.boolean(), text: mapped }, ({ flag, text }) =>
    Query.select({ flag, text, json: Json.buildArray(flag, text) }))
  const sqlite = Sq.Compiler.compile(statement)
  expect(sqlite.bind({ flag: false, text: "42" }).params).toEqual([0, "42", "false", '"42"'])
  const pg = Pg.Compiler.compile(statement)
  expect(pg.bind({ flag: false, text: "42" }).params).toEqual([false, "42", "false", '"42"'])
  expect(calls).toBe(2)
})

test("SQL NULL and a non-nullable JSON parameter containing JSON null stay distinct", async () => {
  const statement = Statement.make({
    document: Column.json(Schema.NullOr(Schema.Number)),
    optional: Column.json(Schema.Number).pipe(Column.nullable)
  }, ({ document, optional }) => Query.select({
    documentMissing: Query.isNull(document), optionalMissing: Query.isNull(optional)
  }))
  const input = { optional: null, document: null }
  const sqlite = Sq.Compiler.compile(statement)
  expect(sqlite.bind(input).params).toEqual(["null", null])
  expect(Pg.Compiler.compile(statement).bind(input).params).toEqual(["null", null])
  expect(My.Compiler.compile(statement).bind(input).params).toEqual(["null", null])
  expect(() => sqlite.bind({ ...input, document: NaN })).toThrow(Sq.Compiler.ParameterEncodingError)
  const rows = await Effect.runPromise(Sq.Executor.make().prepare(sqlite).execute(input).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(rows).toEqual([{ documentMissing: false, optionalMissing: true }])
})

test("whole scalar values decode while JSON constructors retain their stored values", async () => {
  const count = Column.text().pipe(Column.schema(Schema.NumberFromString))
  const statement = Statement.make({ count }, ({ count }) => Query.select({
    count, wrapped: Json.toJson(count), object: Json.buildObject({ count }), list: Json.buildArray(count)
  }))
  const compiled = Sq.Compiler.compile(statement)
  const expected = { count: 7, wrapped: "7", object: { count: "7" }, list: ["7"] } as const
  expect(Schema.is(compiled.projection.schema)(expected)).toBeTrue()
  expect(Schema.is(compiled.projection.schema)({ ...expected, wrapped: 7 })).toBeFalse()
  const rows = await Effect.runPromise(Sq.Executor.make().prepare(compiled).execute({ count: 7 }).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(rows).toEqual([expected])
})

test("bind errors are typed, scoped to the offending parameter and omit values from messages", async () => {
  const compiled = Pg.Compiler.compile(insert)
  const input = { id: 1, data: { count: 1 }, label: null }
  const invalid = await Effect.runPromise(Effect.flip(compiled.bindEffect({
    ...input, data: { count: "private" } as never
  })))
  expect(invalid).toBeInstanceOf(Pg.Compiler.ParameterEncodingError)
  expect(invalid.parameter).toBe("data")
  expect(invalid.reason).toBe("invalid")
  expect(invalid.message).not.toContain("private")
  expect(() => compiled.bind({ ...input, extra: 1 } as never)).toThrow("parameter 'extra' is unexpected")
  expect(() => compiled.bind({ id: 1 } as never)).toThrow("parameter 'data' is missing")
  expect(() => compiled.bind({ ...input, id: null } as never)).toThrow("parameter 'id' is invalid")
  expect(() => compiled.bind(null as never)).toThrow(Pg.Compiler.ParameterEncodingError)
})

test("compilation rejects unused declarations and foreign markers, including the same name from a different statement", async () => {
  // @ts-expect-error Test runtime validation for untyped callers.
  const unused = Statement.make({ ignored: Column.text() }, () => Query.select({ id: Query.literal(1) }))
  const error = await Effect.runPromise(Effect.flip(Sq.Compiler.compileEffect(unused)))
  expect(error).toBeInstanceOf(Sq.Compiler.QueryRenderError)
  expect(error.cause).toBeInstanceOf(Error)
  // @ts-expect-error Existing plans keep their own slots.
  const foreign = Statement.make({ id: records.id }, () => read.plan)
  expect(() => Sq.Compiler.compile(foreign as never)).toThrow("Unbound statement parameter 'id'")
  expect(() => Sq.Compiler.compile(read.plan as never)).toThrow("Unbound statement parameter 'id'")
  expect(() => Pg.Renderer.make().render(read.plan as never)).toThrow("Unbound statement parameter 'id'")
  expect(() => My.Renderer.make().render(read.plan as never)).toThrow("Unbound statement parameter 'id'")
  expect(() => Sq.Renderer.make().render(read.plan as never)).toThrow("Unbound statement parameter 'id'")
  expect(() => Sq.Renderer.make().render(read.plan.pipe(Query.limit(2)) as never)).toThrow("Unbound statement parameter 'id'")
  expect(Sq.Compiler.compile(read).bind({ id: 7 }).params).toEqual([7])
})

test("named inputs in nested queries and JSON keep their names across binding", async () => {
  const statement = Statement.make({ id: records.id, text: Column.text() }, ({ id, text }) =>
    Query.select({
      id: Query.scalar(Query.select({ id })),
      info: Json.buildObject({ text, id })
    }))
  for (const compiled of [Pg.Compiler.compile(statement), My.Compiler.compile(statement), Sq.Compiler.compile(statement)]) {
    expect(compiled.parameterNames).toEqual(["id", "text"])
    expect(compiled.parameterized).toBeTrue()
    const bound = compiled.bind({ id: 7, text: "seven" })
    expect(compiled.parameterCount).toBe(bound.params.length)
    expect(bound.params.length).toBeGreaterThan(compiled.parameterNames.length)
  }
  const rows = await Effect.runPromise(Sq.Executor.make().prepare(statement).execute({ id: 7, text: "seven" }).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
  expect(rows).toEqual([{ id: 7, info: { text: "seven", id: 7 } }])
})

test("equal parameter declarations never share a runtime marker", () => {
  const shape = { id: records.id }
  const identity = Symbol()
  const statement = Statement.make(shape, ({ id }) => {
    const foreign = Statement.make(shape, ({ id: local }) =>
      Query.select({ local, foreign: Query.scalar(Query.select({ id })) }), identity)
    expect(() => Pg.Compiler.compile(foreign)).toThrow("Unbound statement parameter 'id'")
    return Query.select({ id })
  }, identity)
  expect(Pg.Compiler.compile(statement).bind({ id: 4 }).params).toEqual([4])
})
