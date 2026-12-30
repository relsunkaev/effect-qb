import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Casing, Column, Function, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const pg = Pg.Renderer.make()
const my = My.Renderer.make()
const sq = Sq.Renderer.make()
const base = Table.make("entries", { id: Column.int(), other: Column.int(), label: Column.text(), ref: Column.uuid() })
const ids = Q.select({ id: base.id }).pipe(Q.from(base))
const seed = Q.select({ n: Q.literal(1) })

test("CTEs respect emitted base names, folding and independent sibling owners", () => {
  const names = Table.make("LineItems", { id: Column.int() }).pipe(Casing.withCasing("snake_case"))
  const aliased = Table.alias(names, "l")
  const hidden = Q.select({ id: aliased.id }).pipe(Q.from(aliased), Q.with("line_items"))
  // @ts-expect-error untyped callers still cannot shadow a cased table
  expect(() => pg.render(Q.select({ id: hidden.id }).pipe(Q.from(hidden)))).toThrow(/shadows.*line_items/)
  const first = Q.select({ id: Q.literal(1) }).pipe(Q.with("items"))
  const second = Q.select({ id: Q.literal(2) }).pipe(Q.with("ITEMS"))
  const one = Q.select({ id: first.id }).pipe(Q.from(first))
  const two = Q.select({ id: second.id }).pipe(Q.from(second))
  const nested = Q.select({ id: first.id, other: Q.scalar(two) }).pipe(Q.from(first))
  expect(pg.render(nested).sql).toContain('with "ITEMS"')
  // @ts-expect-error MySQL folds CTE names
  expect(() => my.render(nested)).toThrow(/different plan/)
  // @ts-expect-error SQLite folds CTE names
  expect(() => sq.render(nested)).toThrow(/different plan/)
  const db = new Database(":memory:")
  try {
    const independent = sq.render(Q.select({ a: Q.scalar(one), b: Q.scalar(two) }))
    expect(db.query(independent.sql).get(...independent.params as number[])).toEqual({ a: 1, b: 2 })
    const shared = sq.render(Q.select({ a: Q.scalar(one), b: first.id }).pipe(Q.from(first)))
    expect(shared.params).toEqual([1])
    expect(db.query(shared.sql).get(...shared.params as number[])).toEqual({ a: 1, b: 1 })
  } finally {
    db.close()
  }
})

test("write CTEs without RETURNING run once without becoming a FROM item", () => {
  // @ts-expect-error SQL commands are not CTE bodies
  expect(() => Q.commit().pipe(Q.with("cmd"))).toThrow(/CTE requires/)
  // @ts-expect-error DDL is not a CTE body
  expect(() => Q.with(Q.createTable(base), "ddl")).toThrow(/CTE requires/)
  const gone = Q.delete(base).pipe(Q.where(Q.eq(base.id, 1)), Q.with("removed"))
  // @ts-expect-error There is no row set to read
  expect(() => pg.render(Q.select({ ok: Q.literal(1) }).pipe(Q.from(gone)))).toThrow(/requires RETURNING/)
  const mysqlOnly = Table.make("my", { n: My.Column.custom(Schema.Number, My.Type.tinyint()) })
  const removeMy = Q.delete(mysqlOnly).pipe(Q.with("removed"))
  // @ts-expect-error An incompatible dialect cannot be hidden inside an effect.
  expect(() => ids.pipe(Pg.Query.withEffect(removeMy))).toThrow(/PostgreSQL-compatible/)
  // @ts-expect-error Attaching a write cannot turn it into a readable source.
  expect(() => pg.render(Q.select({ ok: Q.literal(1) }).pipe(Q.from(gone), Pg.Query.withEffect(gone)))).toThrow(/requires RETURNING/)
  const first = Symbol()
  const second = Symbol()
  const owned = Q.scoped(gone, first)
  const other = Q.scoped(Q.delete(base).pipe(Q.where(Q.eq(base.id, 1)), Q.with("removed")), second)
  // @ts-expect-error Two separately defined writes cannot share a CTE name.
  expect(() => pg.render(ids.pipe(Pg.Query.withEffect(owned), Pg.Query.withEffect(other)))).toThrow(/different plan/)
  const active = ids.pipe(Pg.Query.withEffect(owned), Pg.Query.withEffect(owned))
  expect(Q.analyze(active)).toMatchObject({ ctes: ["removed"], reads: ["entries"], writes: ["entries"] })
  const compiled = pg.render(active)
  expect(compiled.sql).toStartWith('with "removed" as (delete from "entries"')
  expect(compiled.sql.match(/delete from/g)).toHaveLength(1)
  expect(compiled.params).toEqual([1])
  // @ts-expect-error Modifying CTEs are PostgreSQL only
  expect(() => sq.render(active)).toThrow(/data-modifying cte/)
  const parameterized = Statement.make({ id: Column.int() }, ({ id }) => {
    const pending = Q.delete(base).pipe(Q.where(Q.eq(base.id, id)), Q.with("delete_one"))
    return Q.select({ marker: Q.literal(7) }).pipe(Pg.Query.withEffect(pending))
  })
  const statement = Pg.Compiler.compile(parameterized)
  expect(statement.parameterNames).toEqual(["id"])
})

test("recursive terms retain native SQL identities and self placement", () => {
  const labels = Q.select({ n: base.label }).pipe(Q.from(base))
  expect(() => {
    // @ts-expect-error UUID is not text
    Q.withRecursive(labels, "items", self => Q.select({ n: base.ref }).pipe(Q.from(self), Q.crossJoin(base)))
  }).toThrow(/common SQL result type/)
  // @ts-expect-error Recursive inputs cannot be duplicated
  expect(() => Q.withRecursive(seed, "seq", self => {
    const term = Q.select({ n: self.n }).pipe(Q.from(self))
    return Q.unionAll(term, term)
  })).toThrow(/only once/)
  // A scalar resolves its row count immediately, before the step is built.
  expect(() => {
    // @ts-expect-error The scalar query cannot read a detached working table.
    Q.withRecursive(seed, "seq", self => Q.select({ n: Q.scalar(Q.select({ n: self.n }).pipe(Q.from(self))) }))
  }).toThrow("Recursive reference used outside its definition: seq")
  expect(() => {
    // @ts-expect-error EXISTS keeps the nested query until the step's placement check.
    Q.withRecursive(seed, "seq", self => Q.select({ n: Q.literal(2) }).pipe(
      Q.where(Q.exists(Q.select({ n: self.n }).pipe(Q.from(self))))
    ))
  }).toThrow(/expression subquery/)
  const independent = Q.withRecursive(seed, "seq", self =>
    Q.select({ n: Function.add(self.n, Q.scalar(seed)) }).pipe(Q.from(self), Q.where(Q.lt(self.n, 3)))
  )
  const statement = sq.render(Q.select({ n: independent.n }).pipe(Q.from(independent), Q.orderBy(independent.n)))
  const db = new Database(":memory:")
  try {
    expect(db.query(statement.sql).all(...statement.params as number[])).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
  } finally {
    db.close()
  }
  const optional = Q.withRecursive(seed, "seq", self =>
    Q.select({ n: Q.literal(2) }).pipe(Q.from(base), Q.leftJoin(self, Q.eq(self.n, base.id)))
  )
  const read = Q.select({ n: optional.n }).pipe(Q.from(optional))
  // @ts-expect-error The recursive input is nullable
  expect(() => pg.render(read)).toThrow(/recursive CTE step/)
  // @ts-expect-error MySQL requires a preserved recursive input
  expect(() => my.render(read)).toThrow(/recursive CTE step/)
  expect(sq.render(read).sql).toContain("left join")
})

test("recursive operation restrictions depend on the engine", () => {
  const paged = Q.withRecursive(seed, "seq", self => Q.select({ n: Function.add(self.n, 1) }).pipe(
    Q.from(self), Q.where(Q.lt(self.n, 3)), Q.limit(2)
  ))
  const query = Q.select({ n: paged.n }).pipe(Q.from(paged))
  expect(pg.render(query).sql).toContain("limit ")
  // @ts-expect-error a parenthesized MySQL recursive operand cannot use LIMIT
  expect(() => my.render(query)).toThrow(/recursive CTE step/)
  // @ts-expect-error the SQLite renderer wraps a local LIMIT in an illegal nested SELECT
  expect(() => sq.render(query)).toThrow(/recursive CTE step/)
  const amount = Q.select({ value: Q.literal(1) }).pipe(Q.with("amount"))
  const local = Q.withRecursive(seed, "seq", self =>
    Q.select({ n: Function.add(self.n, amount.value) }).pipe(Q.from(self), Q.crossJoin(amount))
  )
  // @ts-expect-error SQLite would wrap the recursive term in an illegal subquery.
  expect(() => sq.render(Q.select({ n: local.n }).pipe(Q.from(local)))).toThrow(/recursive CTE step/)
  const grouped = Q.withRecursive(seed, "seq", self =>
    Q.select({ n: self.n }).pipe(Q.from(self), Q.groupBy(self.n))
  )
  const read = Q.select({ n: grouped.n }).pipe(Q.from(grouped))
  expect(pg.render(read).sql).toContain("group by")
  // @ts-expect-error SQLite rejects grouped recursive inputs
  expect(() => sq.render(read)).toThrow(/recursive CTE step/)
  // @ts-expect-error MySQL rejects grouped recursive inputs
  expect(() => my.render(read)).toThrow(/recursive CTE step/)
})

test("recursive scope distinguishes local aggregates, windows and compound operators", () => {
  // @ts-expect-error An aggregate inside a derived input still reads the recursive table.
  expect(() => Q.withRecursive(seed, "agg", self => {
    const inner = Q.select({ n: Q.coalesce(Q.max(self.n), Q.literal(2)) }).pipe(Q.from(self), Q.as("input"))
    return Q.select({ n: inner.n }).pipe(Q.from(inner))
  })).toThrow(/cannot aggregate/)
  expect(() => {
    // @ts-expect-error The self reference is on the forbidden side of EXCEPT.
    Q.withRecursive(seed, "seq", self => Q.except(seed, Q.select({ n: self.n }).pipe(Q.from(self))))
  }).toThrow(/restricted set operand/)
  expect(() => {
    // @ts-expect-error INTERSECT ALL forbids both sides.
    Q.withRecursive(seed, "seq", self => Q.intersectAll(Q.select({ n: self.n }).pipe(Q.from(self)), seed))
  }).toThrow(/restricted set operand/)
  const windowed = Q.withRecursive(seed, "win", self =>
    Q.select({ n: Q.coalesce(Q.over(Q.max(self.n)), Q.literal(2)) }).pipe(Q.from(self))
  )
  const windows = Q.select({ n: windowed.n }).pipe(Q.from(windowed))
  expect(pg.render(windows).sql).toContain("over")
  // @ts-expect-error MySQL rejects window functions on recursive inputs.
  expect(() => my.render(windows)).toThrow(/recursive CTE step/)
  // @ts-expect-error SQLite rejects window functions on recursive inputs.
  expect(() => sq.render(windows)).toThrow(/recursive CTE step/)
  const small = Table.make("tiny", { id: Pg.Column.int2() })
  const narrow = Q.select({ n: small.id }).pipe(Q.from(small))
  const wide = Q.withRecursive(narrow, "wide", self =>
    Q.select({ n: base.id }).pipe(Q.from(self), Q.crossJoin(base))
  )
  // @ts-expect-error PostgreSQL requires a seed cast to the promoted native type.
  expect(() => pg.render(Q.select({ n: wide.n }).pipe(Q.from(wide)))).toThrow(/recursive CTE step/)
})
