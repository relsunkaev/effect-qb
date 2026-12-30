import { expect, test } from "bun:test"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Hstore from "effect-qb/postgres/hstore"
import * as Tree from "effect-qb/postgres/ltree"
import * as Vector from "effect-qb/postgres/vector"

test("extension arrays bind one parameter per column and keep ordinary arrays native", () => {
  const docs = Table.make("docs", {
    paths: Tree.make("extensions").column().pipe(Pg.Column.array()),
    embeddings: Vector.column(3).pipe(Pg.Column.array()),
    labels: Hstore.column().pipe(Pg.Column.array({ nullableElements: true })),
    numbers: Column.int().pipe(Pg.Column.array())
  })
  const values = {
    paths: ["A.B", "C"], embeddings: [[1, 2, 3], [4, 5, 6]],
    labels: [{ key: "O'Brien" }, null], numbers: [1, 2]
  }
  const insert = Pg.Renderer.make().render(Query.insert(docs, values))
  expect(insert.sql).toContain("as extensions.ltree[]")
  expect(insert.sql).toContain("as vector[]")
  expect(insert.sql).toContain("as hstore[]")
  expect(insert.sql).not.toContain("O'Brien")
  expect(insert.params).toHaveLength(4)
  expect(insert.params[3]).toEqual([1, 2])
  const prepared = Pg.Compiler.compile(Statement.make(docs.columns, params => Query.insert(docs, params)))
  expect(prepared.bind(values).params).toEqual(insert.params)
  expect(prepared.bind({ ...values, labels: [null, null] }).params[2]).toEqual("{NULL,NULL}")
  expect(() => prepared.bind({ ...values, embeddings: [[1, 2]] })).toThrow()
})

test("a whole-array mapping overrides the scalar driver encoder", () => {
  const rows = Table.make("rows", {
    labels: Hstore.column().pipe(Pg.Column.array(), Column.driverValueMapping({ toDriver: () => "override" }))
  })
  const values = { labels: [{ key: "value" }] }
  expect(Pg.Renderer.make().render(Query.insert(rows, values)).params).toEqual(["override"])
  const prepared = Pg.Compiler.compile(Statement.make(rows.columns, params => Query.insert(rows, params)))
  expect(prepared.bind(values).params).toEqual(["override"])
})
