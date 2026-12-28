import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Function as F, Query, Statement, Table, Type } from "#standard"
import * as My from "#mysql"
import * as Pg from "#postgres"
import * as Sq from "#sqlite"

const items = Table.make("items", {
  id: Column.int().pipe(Column.primaryKey),
  code: Column.varchar(2)
})
const valid = { id: 1, code: "ok" }
const invalid = { id: 2, code: "long" }
const failure = <E>(operation: Effect.Effect<unknown, E>) => Effect.runSync(Effect.flip(operation))

test("invalid literals fail compilation and execution without throwing from write builders", () => {
  let calls = 0
  const writer = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) })
  const source = Table.alias(items, "incoming")
  const plans = [
    Query.insert(items, invalid),
    Query.update(items, { code: Query.literal(invalid.code) }),
    Query.insert(items).pipe(Query.from(Query.values([valid, invalid]))),
    Query.insert(items).pipe(Query.from(Query.unnest({ id: [1, 2], code: ["ok", "long"] }, "batch"))),
    Query.insert(items, valid).pipe(Query.onConflict("id", { update: { code: "long" } })),
    Query.upsert(items, valid, "id", { code: "long" }),
    Query.merge(items, source, Query.eq(items.id, source.id), { whenMatched: { update: { code: "long" } } })
  ]
  for (const plan of plans) {
    expect(Query.analyze(plan).capabilities).toContain("write")
    expect(() => Pg.Renderer.make().render(plan)).toThrow(/length of at most 2/)
    for (const op of [Pg.Compiler.compileEffect(plan), writer.execute(plan), writer.prepare(plan).executeResult]) {
      expect(failure(op)).toMatchObject({ _tag: "QueryRenderError", cause: expect.any(Schema.SchemaError) })
    }
  }
  expect(calls).toBe(0)
})

test("invalid date inputs and window defaults fail in all dialects before driver calls", () => {
  const dates = Table.make("dates", { day: Column.date().pipe(Column.schema(Schema.DateFromString)) })
  const badDate = Query.insert(dates, { day: new Date(NaN) })
  const window = Query.select({
    prior: F.lag(items.code, { spec: { orderBy: [{ value: items.id }] }, default: "long" })
  }).pipe(Query.from(items))
  for (const plan of [badDate, window]) {
    for (const op of [Pg.Compiler.compileEffect(plan), My.Compiler.compileEffect(plan), Sq.Compiler.compileEffect(plan)]) {
      expect(failure(op)).toBeInstanceOf(Pg.Compiler.QueryRenderError)
    }
  }
  expect(() => Sq.Renderer.make().render(badDate)).toThrow("Expected a valid Date value")
})

test("direct JSON writes reject non-finite numbers instead of silently storing JSON null", () => {
  const docs = Table.make("docs", { payload: Column.json(Schema.Struct({ score: Schema.Number })) })
  const named = Statement.make({ payload: docs.payload }, input => Query.insert(docs, input))
  const compiled = Pg.Compiler.compile(named)
  for (const score of [NaN, Infinity, -Infinity]) {
    const input = { payload: { score } }
    expect(failure(compiled.bindEffect(input))).toBeInstanceOf(Pg.Compiler.ParameterEncodingError)
    const plan = Query.insert(docs, input)
    expect(failure(Pg.Compiler.compileEffect(plan))).toBeInstanceOf(Pg.Compiler.QueryRenderError)
    expect(() => My.Renderer.make().render(plan)).toThrow("Expected a JSON value")
    expect(() => Sq.Renderer.make().render(plan)).toThrow("Expected a JSON value")
  }
})

test("sparse JSON arrays fail encoding, but explicit nulls remain valid", () => {
  const docs = Table.make("docs", { payload: Column.json(Schema.Unknown) })
  const named = Statement.make({ payload: docs.payload }, input => Query.insert(docs, input))
  const sparse: number[] = []
  sparse[1] = 1
  const data = { payload: sparse }
  expect(failure(Pg.Compiler.compileEffect(Query.insert(docs, data)))).toBeInstanceOf(Pg.Compiler.QueryRenderError)
  expect(failure(Pg.Compiler.compile(named).bindEffect(data))).toBeInstanceOf(Pg.Compiler.ParameterEncodingError)
  expect(Pg.Compiler.compile(Query.insert(docs, { payload: [null, 1] })).bind().params).toEqual(["[null,1]"])
})

test("renderer JSON encoders own the representation of literal, bound and UNNEST values", () => {
  const docs = Table.make("docs", { event: Column.json(Schema.Unknown) })
  const renderer = Pg.Renderer.make({ valueMappings: { json: {
    toDriver: value => value instanceof Date ? JSON.stringify(value.toISOString()) : undefined
  } } })
  const input = { event: new Date("2026-01-02T03:04:05Z") }
  const encoded = JSON.stringify(input.event.toISOString())
  const insert = Query.insert(docs, input)
  const named = Statement.make({ event: docs.event }, row => Query.insert(docs, row))
  const batch = Query.insert(docs).pipe(Query.from(Query.unnest({ event: [input.event] }, "batch")))
  expect(renderer.render(insert).params).toEqual([encoded])
  expect(Pg.Compiler.compile(named, renderer).bind(input).params).toEqual([encoded])
  expect(renderer.render(batch).params).toEqual([[encoded]])
  expect(() => renderer.render(Query.insert(docs, { event: 42 }))).toThrow("Parameter has no driver representation")

  const decodeOnly = Pg.Renderer.make({ valueMappings: { json: { fromDriver: value => value } } })
  expect(() => decodeOnly.render(insert)).toThrow("Expected a JSON value")
  expect(() => Pg.Compiler.compile(named, decodeOnly).bind(input)).toThrow(Pg.Compiler.ParameterEncodingError)
})

test("explicit column and type JSON encoders override renderer mappings, which override dialect defaults", () => {
  const type = Type.driverValueMapping(Type.json(), { toDriver: () => '"type"' })
  const mapped = Column.custom(Schema.Unknown, type)
  const docs = Table.make("docs", {
    a: mapped.pipe(Column.driverValueMapping({ toDriver: () => '"column"' })),
    b: mapped,
    c: Column.json(Schema.Unknown)
  })
  const options = { valueMappings: { json: { toDriver: () => '"renderer"' } } }
  const value = new Date("2026-01-01")
  const insert = Query.insert(docs, { a: value, b: value, c: value })
  expect(Pg.Renderer.make(options).render(insert).params).toEqual(['"column"', '"type"', '"renderer"'])

  const mysql = Table.make("data", { value: My.Column.custom(Schema.Unknown, My.Datatypes.mysqlDatatypes.json()) })
  const sqlite = Table.make("data", { value: Sq.Column.custom(Schema.Unknown, Sq.Datatypes.sqliteDatatypes.json()) })
  expect(My.Renderer.make(options).render(Query.insert(mysql, { value })).params).toEqual(['"renderer"'])
  expect(Sq.Renderer.make(options).render(Query.insert(sqlite, { value })).params).toEqual(['"renderer"'])
})

test("literal normalization respects custom encoders, JSON null and SQL NULL", () => {
  const docs = Table.make("docs", {
    required: Column.json(Schema.NullOr(Schema.Number)),
    optional: Column.json(Schema.Number).pipe(Column.nullable),
    event: Column.json(Schema.Unknown).pipe(Column.driverValueMapping({
      toDriver: value => value instanceof Date ? JSON.stringify(value.toISOString()) : undefined
    }))
  })
  const valid = { required: null, optional: null, event: new Date("2026-01-02T03:04:05Z") }
  const expected = ["null", JSON.stringify(valid.event.toISOString())]
  const plan = Query.insert(docs, valid)
  expect(Pg.Compiler.compile(plan).bind().params).toEqual(expected)
  expect(My.Compiler.compile(plan).bind().params).toEqual(expected)
  expect(Sq.Compiler.compile(plan).bind().params).toEqual(expected)
  const invalid = Query.insert(docs, { ...valid, event: 1 })
  expect(() => Pg.Renderer.make().render(invalid)).toThrow("Parameter has no driver representation")
  expect(failure(Pg.Compiler.compileEffect(invalid))).toBeInstanceOf(Pg.Compiler.QueryRenderError)
})
