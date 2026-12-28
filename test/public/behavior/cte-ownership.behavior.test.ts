import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Fragment, Function, Query as Q, Statement, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const renderers = [Sq.Renderer.make(), Pg.Renderer.make(), My.Renderer.make()]

test("a scalar subquery uses a sibling CTE once in either FROM order", () => {
  const b = Q.select({ id: Q.literal(11) }).pipe(Q.with("b"))
  const sub = Q.select({ id: b.id }).pipe(Q.from(b))
  const a = Q.select({ id: Q.scalar(sub), label: Q.literal("first") }).pipe(Q.with("a"))
  const select = Q.select({ first: a.id, second: b.id, label: a.label, marker: Q.literal(42) })
  for (const query of [
    select.pipe(Q.from(a), Q.crossJoin(b)),
    select.pipe(Q.from(b), Q.crossJoin(a))
  ]) {
    expect(Q.analyze(query).parameters).toBe(3)
    for (const renderer of renderers) {
      const { sql, params } = renderer.render(query)
      expect(params).toEqual([11, "first", 42])
      expect(sql.match(/with /g)).toHaveLength(1)
      expect(sql).toMatch(/^with ["`]b["`] as \(.*\), ["`]a["`] as \(/)
    }
  }
})

test("SQLite evaluates a shared volatile CTE only once for a sibling's nested query", () => {
  const value = Fragment.expression({
    dbType: Type.text(), schema: Schema.String, nullability: "never"
  })`hex(randomblob(8))`
  const b = Q.select({ id: value }).pipe(Q.with("b"))
  const sub = Q.select({ id: b.id }).pipe(Q.from(b))
  const a = Q.select({ id: Q.scalar(sub) }).pipe(Q.with("a"))
  const query = Q.select({ first: a.id, second: b.id }).pipe(Q.from(a), Q.crossJoin(b))
  const { sql } = Sq.Renderer.make().render(query)
  const db = new Database(":memory:")
  try {
    const row = db.query<{ first: string, second: string }, []>(sql).get()
    expect(row?.first).toHaveLength(16)
    expect(row?.second).toBe(row!.first)
  } finally {
    db.close()
  }
})

test("a dependency of a later CTE is owned by the surrounding WITH list", () => {
  const shared = Q.select({ id: Q.literal(5) }).pipe(Q.with("shared"))
  const read = Q.select({ id: shared.id }).pipe(Q.from(shared))
  const first = Q.select({ id: Q.scalar(read) }).pipe(Q.with("first"))
  const last = read.pipe(Q.with("last"))
  const query = Q.select({ first: first.id, last: last.id }).pipe(Q.from(first), Q.crossJoin(last))
  expect(Q.analyze(query).parameters).toBe(1)
  for (const renderer of renderers) {
    const { sql, params } = renderer.render(query)
    expect(params).toEqual([5])
    expect(sql.match(/with /g)).toHaveLength(1)
  }
})

test("recursive references stay in the step and never become physical reads", () => {
  const seed = Q.select({ n: Q.literal(1) })
  let escaped: (() => void) | undefined
  const seq = Q.withRecursive(seed, "seq", self => {
    const next = Q.select({ n: Function.add(self.n, 1) }).pipe(Q.from(self), Q.where(Q.lt(self.n, 3)))
    escaped = () => Sq.Renderer.make().render(next)
    return next
  })
  const query = Q.select({ n: seq.n }).pipe(Q.from(seq))
  expect(Q.analyze(query)).toMatchObject({ ctes: ["seq"], reads: [], parameters: 3 })
  expect(escaped).toThrow("outside its definition")
  for (const renderer of renderers) {
    const result = renderer.render(query)
    expect(result.sql).toStartWith("with recursive ")
    expect(result.params).toEqual([1, 1, 3])
  }
  const physical = Table.make("seq", { n: Column.int() })
  const collision = Q.select({ n: physical.n }).pipe(Q.from(physical), Q.withRecursive("seq"))
  const invalid = Q.select({ n: collision.n }).pipe(Q.from(collision))
  expect(() => Sq.Renderer.make().render(invalid)).toThrow("shadows an unqualified table")
})

test("prepared bindings follow sibling dependency order on every engine", () => {
  const stmt = Statement.make({ value: Column.int() }, ({ value }) => {
    const b = Q.select({ n: value }).pipe(Q.with("b"))
    const sub = Q.select({ n: b.n }).pipe(Q.from(b))
    const a = Q.select({ n: Q.scalar(sub) }).pipe(Q.with("a"))
    return Q.select({ a: a.n, b: b.n, last: Q.literal(42) }).pipe(Q.from(a), Q.crossJoin(b))
  })
  for (const compiler of [Pg.Compiler, My.Compiler, Sq.Compiler]) {
    const compiled = compiler.compile(stmt)
    expect(compiled.bind({ value: 8 }).params).toEqual([8, 42])
    expect(compiled.bind({ value: 9 }).params).toEqual([9, 42])
  }
})
