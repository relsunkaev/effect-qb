import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import { Column, Projection, Query, Scalar, Statement, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Copy from "effect-qb/postgres/copy"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Vector from "effect-qb/postgres/vector"

const pg = Pg.Renderer.make()
const install = (version: string) => Pg.Extension.install({ name: "tokens", schema: "Index Data", version })
const current = install("2.1")
const token = current.type({ name: "token", schema: Schema.NumberFromString })
const signature = { name: "parse", parameters: [token], returns: token, ...current.declaration } as const

test("an extension declaration qualifies overloads, classes and parameter casts without contacting a catalog", () => {
  const parse = Pg.Function.define({ ...signature, supportedVersions: ["2.1"] })
  const equal = Pg.Operator.binary({
    ...current.declaration, operator: "#=", left: token, right: token, result: Type.boolean(), volatility: "immutable"
  })
  const query = Query.select({ x: equal(parse(12), 34) })
  const { sql, params } = pg.render(query)
  expect(sql).toContain('"Index Data"."parse"(cast($1 as "Index Data".token))')
  expect(sql).toContain('operator("Index Data".#=)')
  expect(params).toEqual(["12", "34"])
  expect(Query.analyze(query).extensions).toEqual(["tokens"])
  expect(current.operatorClass({ name: "token_ops", method: "btree", input: token })).toMatchObject({
    name: '"Index Data".token_ops', extensionVersion: "2.1", extension: "tokens", input: token
  })
})

test("widened installation and overload attributes are checked on construction and invocation", () => {
  const earlier = install("1.0").type({ name: "token", schema: Schema.NumberFromString })
  const versioned = Table.make("versioned", { id: earlier.column() })
  expect(() => install("")).toThrow("version")
  expect(() => Pg.Function.define({ ...signature, supportedVersions: ["1.0"] })).toThrow("version")
  expect(() => Pg.Function.define({ ...signature, returnsSet: true as never })).toThrow("set")
  expect(() => Pg.Function.define({ ...signature, volatility: "unknown" as never })).toThrow("volatility")
  expect(() => Pg.Function.define({ ...signature, returns: earlier })).toThrow("installation")
  expect(() => current.operatorClass({ name: "token_ops", method: "btree", input: earlier })).toThrow("installation")
  const parse = Pg.Function.define(signature)
  expect(() => parse(versioned.id)).toThrow("extension argument")
  const unstable = Pg.Function.define({ name: "current_value", parameters: [], returns: Type.int(), volatility: "stable" })
  const threshold: Scalar.Any = Trigram.matches("cat", "cats")
  expect(() => Table.make("bad", { n: Column.boolean().pipe(Column.generated(threshold)) })).toThrow("immutable")
  const expression: Scalar.Any = unstable()
  expect(() => Table.make("bad", { n: Column.int().pipe(Column.generated(expression)) })).toThrow("immutable")
})

test("custom routines require explicit immutability only in generated and indexed expressions", () => {
  const sample = Pg.Function.define({
    ...current.declaration, name: "sample", parameters: [], returns: Pg.Type.int4(), readOnly: true, nullability: "never"
  })
  const compare = Pg.Operator.binary({
    ...current.declaration, operator: "#=", left: Pg.Type.int4(), right: Pg.Type.int4(), result: Type.boolean()
  })
  expect(pg.render(Query.select({ sample: sample() })).sql).toContain('"Index Data"."sample"()')
  const table = Table.make("samples", { n: Column.int().pipe(Column.default(sample())) })
  const expression: Scalar.Any = Query.add(sample(), 1)
  const predicate: Scalar.Any = compare(1, 2)
  expect(() => Column.int().pipe(Column.generated(expression))).toThrow("immutable")
  expect(() => table.pipe(Table.option({ kind: "index", keys: [{ kind: "expression", expression }] }))).toThrow("immutable")
  expect(() => Pg.Column.index({ predicate })).toThrow("immutable")
  const opaque: Scalar.Any = Query.isNotNull(Pg.Function.call("hidden", 1))
  expect(() => Pg.Column.index({ predicate: opaque })).toThrow("immutable")
})

test("the custom wire codec sits between driver data and the stored value", () => {
  const amount = Pg.Type.checked({
    name: "app.amount", schema: Schema.Number, storage: Pg.Type.int4(), wire: Schema.NumberFromString
  })
  const measures = Table.make("measures", { n: amount.column() })
  expect(pg.render(Query.insert(measures, { n: 42 })).params).toEqual(["42"])
  const statement = Pg.Compiler.compile(Statement.make({ input: measures.n }, ({ input }) => Query.select({ input })))
  expect(statement.bind({ input: 7 }).params).toEqual(["7"])
  const query = Query.select({ n: measures.n }).pipe(Query.from(measures))
  const projection = Projection.compile(query)
  expect(projection.decode(pg.render(query), { n: "7" })).toEqual({ n: 7 })
  expect(() => projection.decode(pg.render(query), { n: "oops" })).toThrow()
  const storage = { family: "numeric", runtime: "number", compareGroup: "numeric", castTargets: ["text"], traits: {} } as const
  const check = (changes: object) =>
    Pg.Type.checked({ name: "app.amount", schema: Schema.Number, storage: { ...storage, ...changes } })
  expect(() => check({ compareGroup: "text" })).toThrow("descriptor")
  expect(() => check({ implicitTargets: ["boolean"] })).toThrow("descriptor")
  expect(() => check({ runtime: "boolean" })).toThrow("descriptor")
})

test("a SELECT cannot write a known incompatible vector dimension", () => {
  const points = Table.make("points", { v: Vector.column(3) })
  const insert = (n: number) => {
    const source = Table.make("input", { v: Vector.column(n) })
    return pg.render(Query.insert(points).pipe(Query.from(Query.select({ v: source.v }).pipe(Query.from(source)))))
  }
  expect(insert(3).sql).toContain('insert into "points"')
  expect(() => insert(2)).toThrow("assignment")
})

test("COPY validates vector length even after stream elements have widened", async () => {
  const points = Table.make("points", { v: Vector.column(3) })
  const copy = Copy.insertStream(points, { columns: ["v"], driver: () => Sink.collect<Uint8Array>() })
  const write = (v: readonly number[]) => copy(Stream.make({ v }))
  const chunks = await Effect.runPromise(write([1, 2, 3]))
  expect(new TextDecoder().decode(chunks[0])).toEqual("[1,2,3]\n")
  expect(await Effect.runPromise(Effect.flip(write([1, 2])))).toMatchObject({
    _tag: "CopyError", reason: "invalid-row", rowIndex: 0, column: "v"
  })
})
