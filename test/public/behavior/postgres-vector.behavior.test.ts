import { expect, test } from "bun:test"
import { Column, Projection, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Metadata from "effect-qb/postgres/metadata"
import * as Vector from "effect-qb/postgres/vector"

const vec = Vector.make("ext")
const docs = Table.make("docs", {
  id: Column.int(),
  embedding: vec.column(3).pipe(Pg.Column.index({ method: "hnsw", operatorClass: vec.operatorClass.cosine })),
  optional: vec.column().pipe(Column.nullable)
})
const renderer = Pg.Renderer.make()

test("vector keeps column dimensions, index metadata and extension requirements", () => {
  const ddl = Query.createTable(docs)
  expect(renderer.render(ddl).sql).toContain('"embedding" ext.vector(3) not null, "optional" ext.vector)')
  expect(Query.analyze(ddl).extensions).toEqual(["vector"])
  const model = Metadata.toTableModel(docs)
  expect(model.extensions).toEqual(["vector"])
  expect(model.options[0]).toMatchObject({
    kind: "index", method: "hnsw", keys: [{ column: "embedding", operatorClass: "ext.vector_cosine_ops" }]
  })
  expect(Vector.operatorClass).toEqual({
    l2: "vector_l2_ops", l1: "vector_l1_ops", cosine: "vector_cosine_ops", innerProduct: "vector_ip_ops"
  })
})

test("nearest neighbors keep native indexable expressions and bind the query vector", () => {
  const distance = vec.cosineDistance(docs.embedding, [1, 0, -1])
  const query = Query.select({ embedding: docs.embedding, distance }).pipe(
    Query.from(docs), Query.orderBy(distance), Query.limit(2)
  )
  const rendered = renderer.render(query)
  expect(rendered.sql).toContain('order by ("docs"."embedding" operator("ext".<=>) cast($2 as ext.vector)) asc limit $3')
  expect(rendered.params).toEqual(["[1,0,-1]", "[1,0,-1]", 2])
  const literal = Query.select({ d: Vector.negativeInnerProduct([1, 2], [2, 3]) })
  expect(renderer.render(literal).sql).toContain("(cast($1 as vector) <#> cast($2 as vector))")
  expect(Query.analyze(literal).extensions).toEqual(["vector"])
  expect(() => Projection.compile(query).decode(rendered, { embedding: "[1,2]", distance: 1 })).toThrow()
})

test("vector uses the same dimension and coordinate checks for inserts, targets and prepared bindings", () => {
  const insert = (embedding: readonly number[]) => renderer.render(Query.insert(docs, { id: 1, embedding }))
  const prepared = Pg.Compiler.compile(Statement.make({ target: docs.embedding }, ({ target }) =>
    Query.select({ d: vec.l2Distance(docs.embedding, target) }).pipe(Query.from(docs))))
  expect(insert([1, -2, 3]).params).toEqual([1, "[1,-2,3]"])
  expect(prepared.bind({ target: [1, -2, 3] }).params).toEqual(["[1,-2,3]"])
  for (const target of [[], [1, 2], [1, 2, 3, 4], [1, NaN, 3], [1, Infinity, 3], [1, 1e40, 3], [1, 1e-60, 3]]) {
    expect(() => insert(target)).toThrow()
    expect(() => vec.l2Distance(docs.embedding, target)).toThrow()
    expect(() => prepared.bind({ target })).toThrow()
  }
  const mixed = Table.make("mixed", { v: vec.column(2) })
  expect(() => vec.l1Distance(docs.embedding, mixed.v as unknown as typeof docs.embedding)).toThrow("dimensions must match")
})

test("vector guards untyped dimensions, installation schemas and SQL operands", () => {
  expect(Vector.make("schema;select").type().kind).toBe('"schema;select".vector')
  expect(Vector.make("select").type().kind).toBe('"select".vector')
  expect(Vector.make('a.b"c').operatorClass.cosine).toBe('"a.b""c".vector_cosine_ops')
  for (const size of [0, -1, 16001, 1.5, Infinity, NaN, "3)"]) {
    expect(() => Vector.column(size as number)).toThrow(RangeError)
  }
  expect(() => Vector.column(16000)).not.toThrow()
  for (const schema of ["", "a\0b", "a".repeat(64), "é".repeat(32)]) {
    expect(() => Vector.make(schema)).toThrow(TypeError)
  }
  expect(() => vec.innerProduct(docs.id as unknown as typeof docs.embedding, [1, 2, 3])).toThrow(TypeError)
  expect(() => Vector.l2Distance(docs.embedding as unknown as ReturnType<typeof Vector.column>, [1, 2, 3])).toThrow(TypeError)
})
