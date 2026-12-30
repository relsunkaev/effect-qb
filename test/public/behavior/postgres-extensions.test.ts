import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Cast, Column, Query, Scalar, Statement, Table, Type } from "#standard"
import * as Pg from "#postgres"
import * as Sq from "#sqlite"
import * as Trigram from "../../../packages/querybuilder/src/postgres/trigram.ts"

const docs = Table.make("docs", {
  id: Column.int(),
  title: Column.text(),
  description: Column.text().pipe(Column.nullable)
})
const renderer = Pg.Renderer.make()

test("trigram queries retain their extension, source and nullability", () => {
  const similarity = Trigram.similarity(docs.title, "need'le")
  const distance = Trigram.distance(docs.description, "near")
  expect(similarity[Scalar.TypeId].nullability).toBe("never")
  expect(distance[Scalar.TypeId].nullability).toBe("maybe")
  expect(Trigram.distance(null, "test")[Scalar.TypeId].nullability).toBe("always")

  const query = Query.select({ similarity, distance }).pipe(
    Query.from(docs), Query.where(Trigram.matches(docs.title, "filter"))
  )
  const { sql, params } = renderer.render(query)
  expect(sql).toContain('"similarity"("docs"."title", cast($1 as text))')
  expect(sql).toContain('("docs"."description" <-> cast($2 as text))')
  expect(sql).toContain('("docs"."title" % cast($3 as text))')
  expect(params).toEqual(["need'le", "near", "filter"])
  expect(Query.analyze(query)).toMatchObject({
    reads: ["docs"], dialects: ["postgres"], parameters: 3, extensions: ["pg_trgm"]
  })
})

test("routine result schemas track left joins and non-null filters", () => {
  const authors = Table.make("authors", { id: Column.int(), displayName: Column.text() })
  const joined = Query.select({ id: docs.id, score: Trigram.similarity(authors.displayName, "Ed") }).pipe(
    Query.from(docs), Query.leftJoin(authors, Query.eq(docs.id, authors.id))
  )
  const withAuthor = joined.pipe(Query.where(Query.isNotNull(authors.displayName)))
  expect(Schema.is(Query.resultSchema(joined))({ id: 1, score: null })).toBe(true)
  expect(Schema.is(Query.resultSchema(withAuthor))({ id: 1, score: null })).toBe(false)
  expect(Schema.is(Query.resultSchema(withAuthor))({ id: 1, score: 0.5 })).toBe(true)
})

test("trigram inspection and reversed word operators preserve argument order and qualification", () => {
  const trgm = Trigram.make("extensions")
  const query = Query.select({
    tokens: trgm.showTrigrams(docs.title),
    match: trgm.wordMatchedBy(docs.title, "a"),
    strict: trgm.strictWordMatchedBy(docs.title, "b"),
    distance: trgm.reverseWordDistance(docs.title, "c"),
    strictDistance: trgm.reverseStrictWordDistance(docs.title, "d")
  }).pipe(Query.from(docs))
  const { sql, params } = renderer.render(query)
  expect(sql).toContain('"extensions"."show_trgm"("docs"."title")')
  for (const [index, op] of ["%>", "%>>", "<->>", "<->>>"].entries()) {
    expect(sql).toContain(`("docs"."title" operator("extensions".${op}) cast($${index + 1} as text))`)
  }
  expect(params).toEqual(["a", "b", "c", "d"])
  expect(Query.analyze(query)).toMatchObject({ reads: ["docs"], extensions: ["pg_trgm"], opaque: false })
  const valid = Schema.is(Query.resultSchema(query))
  const row = { tokens: ["  c", " ca", "cat", "at "], match: true, strict: true, distance: 0, strictDistance: 0 }
  expect(valid(row)).toBe(true)
  expect(valid({ ...row, tokens: [1] })).toBe(false)
})

test("read-only executors require an explicit assertion for every custom routine", () => {
  const signature = { name: "label", parameters: [Type.text()], returns: Type.text() } as const
  const fn = Pg.Function.define(signature)
  const op = Pg.Operator.binary({
    operator: "%", left: Type.text(), right: Type.text(), result: Pg.Type.bool(), extension: "pg_trgm"
  })
  const agg = Pg.Function.defineAggregate(signature)
  expect(Query.analyze(Query.select({ op: op("a", "b") })).opaque).toBe(true)
  expect(Query.analyze(Query.select({ agg: agg("a") })).opaque).toBe(true)
  const label = Pg.Function.define({ ...signature, readOnly: true })
  const approved = Query.select({ score: Trigram.similarity(label("a"), "b") })
  const nested = Query.select({ score: Trigram.similarity(fn("a"), "b") })
  expect(Query.analyze(approved).opaque).toBe(false)
  expect(Query.analyze(nested).opaque).toBe(true)
  let calls = 0
  const reader = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([{ score: 0 }])
  }) }).pipe(Pg.Executor.readOnly)
  expect(Effect.runSync(Effect.flip(reader.execute(nested)))).toMatchObject({ _tag: "QueryPolicyError" })
  expect(calls).toBe(0)
  expect(Effect.runSync(reader.execute(approved))).toEqual([{ score: 0 }])
  expect(calls).toBe(1)
})

test("schema and function identifiers are quoted separately, operands remain bound", () => {
  const trgm = Trigram.make('my"schema')
  const score = trgm.similarity("a", "b")
  const distance = trgm.distance("c", "d")
  const fn = Pg.Function.define({ name: 'odd"name', parameters: [], returns: Type.text() })
  const { sql, params } = renderer.render(Query.select({ score, distance, val: fn() }))
  expect(sql).toContain('"my""schema"."similarity"(cast($1 as text), cast($2 as text))')
  expect(sql).toContain('operator("my""schema".<->)')
  expect(sql).toContain('"odd""name"()')
  expect(params).toEqual(["a", "b", "c", "d"])
})

test("routine arity and SQL use the same parameter list even if callers reuse the array", () => {
  const parameters = [Type.text()]
  const fn = Pg.Function.define({ name: "trim", parameters, returns: Type.text() })
  parameters.push(Type.text())
  expect(renderer.render(Query.select({ value: fn("x") })).sql).toContain('"trim"(cast($1 as text))')
  expect(() => fn("x", "y")).toThrow("Expected 1 arguments")
})

test("routine literals retain the declared SQL type for overload resolution", () => {
  const abs = Pg.Function.define({ name: "abs", parameters: [Type.real()], returns: Type.real() })
  const length = Pg.Function.define({ name: "length", parameters: [Type.text()], returns: Type.int() })
  const read = Query.select({ a: abs(Query.literal(2)), b: abs(Query.literal(null)), c: length(Query.literal("ab")) })
  const { sql, params } = renderer.render(read)
  expect(sql).toContain('"abs"(cast($1 as real))')
  expect(sql).toContain('"abs"(cast(null as real))')
  expect(sql).toContain('"length"(cast($2 as text))')
  expect(params).toEqual([2, "ab"])
})

test("routine casts translate array element types to PostgreSQL", () => {
  const cardinality = Pg.Function.define({
    name: "cardinality", parameters: [Pg.Type.array(Type.blob())], returns: Type.int()
  })
  expect(renderer.render(Query.select({ size: cardinality([]) })).sql).toContain('cast($1 as bytea[])')
})

test("PostgreSQL descriptors reject nested foreign dialects before rendering", () => {
  const foreign = Sq.Type.clob() as never
  expect(() => Pg.Type.array(foreign)).toThrow("PostgreSQL")
  expect(() => Pg.Type.domain("bad", foreign)).toThrow("PostgreSQL")
  expect(() => Pg.Type.record("bad", { label: Type.text(), mixed: foreign })).toThrow("PostgreSQL")
  expect(() => Pg.Type.range("bad", foreign)).toThrow("PostgreSQL")
  expect(() => Pg.Type.multirange("bad", foreign)).toThrow("PostgreSQL")
})

test("routine signatures accept quoted domain witnesses and preserve literal length", () => {
  const ref = Pg.Schema.make("MixedCase").domain("Order ID", Column.int()).type()
  const typed = Pg.Function.define({
    name: "typed", parameters: [ref, Type.char(), Pg.Type.bit()], returns: ref
  })
  const { sql, params } = renderer.render(Query.select({ value: typed(1, "book", "101") }))
  expect(sql).toContain('cast($1 as "MixedCase"."Order ID")')
  expect(sql).toContain("cast($2 as pg_catalog.bpchar)")
  expect(sql).toContain("cast($3 as pg_catalog.bit)")
  expect(params).toEqual([1, "book", "101"])
})

test("defined PostgreSQL types encode literals and decode columns, casts, and function results", async () => {
  const key = Pg.Type.define({ name: "app.key", schema: Schema.NumberFromString, extension: "tokens" })
  const rows = Table.make("keys", { id: key.column() })
  const lookup = Pg.Function.define({ name: "lookup", parameters: [key], returns: key })
  expect(renderer.render(Query.createTable(rows)).sql).toContain('"id" app.key not null')
  expect(renderer.render(Query.insert(rows, { id: 41 })).params).toEqual(["41"])
  const read = Query.select({ id: rows.id, found: lookup(42), cast: Cast.to("13", key) }).pipe(Query.from(rows))
  expect(Query.analyze(read).extensions).toEqual(["tokens"])
  expect(Query.analyze(Query.select({ id: Cast.to("13", key) })).extensions).toEqual(["tokens"])
  expect(renderer.render(read).params).toEqual(["42", "13"])
  const executor = Pg.Executor.make({
    driver: Pg.Executor.driver(() => Effect.succeed([{ id: "41", found: "42", cast: "13" }]))
  })
  expect(await Effect.runPromise(executor.execute(read))).toEqual([{ id: 41, found: 42, cast: 13 }])
  const mapped = Pg.Type.driverValueMapping(key, { toDriver: (value) => "key-" + value })
  const mappedRows = Table.make("mapped_keys", { id: mapped.column() })
  expect(renderer.render(Query.insert(mappedRows, { id: 12 })).params).toEqual(["key-12"])
})

test("prepared operators and functions retain a custom array codec and its extension", () => {
  const embedding = Pg.Type.define({
    name: "app.embedding", schema: Schema.fromJsonString(Schema.Array(Schema.Number)), extension: "embeddings"
  })
  const items = Table.make("items", { value: embedding.column() })
  const distance = Pg.Operator.binary({
    operator: "<=>", left: embedding, right: embedding, result: Pg.Type.float8(), nullability: "propagate"
  })
  const normalize = Pg.Function.define({
    name: "normalize", parameters: [embedding], returns: embedding, nullability: "propagate"
  })
  const nearest = Statement.make({ target: items.value }, ({ target }) => Query.select({
    score: distance(items.value, target), vector: normalize(items.value)
  }).pipe(Query.from(items)))
  const compiled = Pg.Compiler.compile(nearest)
  expect(Query.analyze(compiled.plan)).toMatchObject({ reads: ["items"], extensions: ["embeddings"] })
  expect(compiled.bind({ target: [1, 2] }).params).toEqual(["[1,2]"])
  expect(compiled.bind({ target: [3, 4] }).params).toEqual(["[3,4]"])
  const literal = Query.select({ score: distance(items.value, [1, 2]) }).pipe(Query.from(items))
  expect(renderer.render(literal).params).toEqual(["[1,2]"])
  const executor = Pg.Executor.make({
    driver: Pg.Executor.driver(() => Effect.succeed([{ score: 0.1, vector: "[1,2]" }]))
  })
  expect(Effect.runSync(executor.prepare(compiled).execute({ target: [1, 2] })))
    .toEqual([{ score: 0.1, vector: [1, 2] }])
})

test("aggregate metadata and star syntax compose through scalar functions", () => {
  const count = Pg.Function.defineAggregate({ name: "count", parameters: [], returns: Pg.Type.int8(), nullability: "never" })
  const best = Pg.Function.defineAggregate({ name: "max", parameters: [Type.text()], returns: Type.text() })
  const metric = Trigram.similarity(best(docs.title), "word")
  expect(metric[Scalar.TypeId].kind).toBe("aggregate")
  expect(metric[Scalar.TypeId].nullability).toBe("maybe")
  const rendered = renderer.render(Query.select({ count: count(), metric }).pipe(Query.from(docs)))
  expect(rendered.sql).toContain('"count"(*)')
  expect(rendered.sql).toContain('"similarity"("max"("docs"."title"), cast($1 as text))')
})

test("invalid type names, operator tokens, argument types and arity are rejected", () => {
  for (const operator of ["--", "a + b", "/*", "+-", "%;select", "x.y", ""]) {
    expect(() => Pg.Operator.binary({ operator, left: Type.text(), right: Type.text(), result: Type.boolean() })).toThrow("operator")
  }
  const quoted = '"my.schema"."Token""ID"'
  expect(Pg.Type.define({ name: quoted, schema: Schema.String }).kind).toBe(quoted)
  const nameWithQuotes = (length: number) => '"' + '""'.repeat(length) + '".token'
  expect(Pg.Type.define({ name: nameWithQuotes(63), schema: Schema.String }).kind).toBe(nameWithQuotes(63))
  expect(() => Pg.Type.define({ name: nameWithQuotes(64), schema: Schema.String })).toThrow("identifier")
  expect(() => Pg.Type.define({ name: '"a\0b".token', schema: Schema.String })).toThrow("identifier")
  for (const name of ["bad name", "text);", "x...", "uuid[]", "", '"".t', '"a.b".c.d', '"a".t;', '"unclosed.t', '"a"b".t']) {
    expect(() => Pg.Type.define({ name, schema: Schema.String })).toThrow("type name")
  }
  expect(() => Trigram.make("")).toThrow("identifier")
  expect(() => Trigram.make("é".repeat(32))).toThrow("identifier")
  expect(() => Pg.Function.define({ name: "a".repeat(64), parameters: [], returns: Type.text() })).toThrow("identifier")
  expect(() => Pg.Type.define({ name: "app." + "a".repeat(64), schema: Schema.String })).toThrow("identifier")
  expect(() => Trigram.matches("a", 4 as never)).toThrow("text")
  expect(() => Trigram.matches(docs.id as never, "a")).toThrow("text")
  expect(() => Reflect.apply(Trigram.distance, null, [])).toThrow("2 arguments")
  const best = Pg.Function.defineAggregate({ name: "max", parameters: [Type.text()], returns: Type.text() })
  expect(() => best(best(docs.title) as never)).toThrow("aggregate")
})
