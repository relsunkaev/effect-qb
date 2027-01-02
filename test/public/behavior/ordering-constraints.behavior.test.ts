import { expect, test } from "bun:test"
import { Aggregate, Checked, Column as C, PrimaryKey, Query as Q, Statement, Table as T, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const pg = Pg.Renderer.make()
const my = My.Renderer.make()
const sq = Sq.Renderer.make()
const a = T.make("items", { id: C.int().pipe(C.primaryKey), x: C.int(), v: C.text() })
const ids = Q.select({ id: a.id }).pipe(Q.from(a))

test("empty SELECT survives PostgreSQL composition but not views, SQLite or MySQL", () => {
  const empty = Q.select({}).pipe(Q.from(a))
  expect(pg.render(empty).sql).toBe('select from "items"')
  const exists = Q.select({ found: Q.exists(empty) })
  expect(pg.render(exists).sql).toContain("exists (select from")
  expect(() => Pg.View.make("empty", empty as never)).toThrow("at least one")
  for (const renderer of [my, sq]) {
    expect(() => renderer.render(empty as never)).toThrow("at least one")
    expect(() => renderer.render(exists as never)).toThrow("at least one")
  }
})

test("requiring bound columns checks nested queries and leaves DDL column names usable", () => {
  const x = Q.column("x", Type.int())
  expect(Checked.requireBoundColumns(ids)).toBe(ids)
  for (const free of [
    Q.select({ x }), ids.pipe(Q.where(Q.gt(x, 1))), ids.pipe(Q.orderBy(x)),
    Q.select({ nested: Q.scalar(Q.select({ x })) })
  ]) {
    expect(pg.render(free).sql).toContain('"x"')
    expect(() => Checked.requireBoundColumns(free as never)).toThrow("bound column")
  }
  const table = T.make("generated", { x: C.int(), y: C.int().pipe(C.generated(Q.add(x, 1))) })
  expect(pg.render(Q.createTable(table).pipe(Checked.requireBoundColumns)).sql).toContain("generated always")
})

test("PostgreSQL DISTINCT ON accepts partial and permuted prefixes and resolves output aliases", () => {
  const on = Pg.Query.distinctOn(a.id, a.x)
  expect(pg.render(ids.pipe(on)).sql).not.toContain("order by")
  expect(pg.render(ids.pipe(on, Q.orderBy(a.x))).sql).toContain("order by")
  expect(pg.render(ids.pipe(Q.orderBy(a.x), on, Q.orderBy(a.x), Q.orderBy(a.id), Q.orderBy(a.v))).sql)
    .toContain('"items"."id" asc, "items"."v" asc')
  const named = Q.select({ id: Q.as(a.id, "bucket") }).pipe(Q.from(a))
  const bucket = Q.column("bucket", Type.int())
  expect(pg.render(named.pipe(Pg.Query.distinctOn(a.id), Q.orderBy(bucket))).sql).toContain('order by "bucket"')
  expect(pg.render(named.pipe(Q.orderBy(a.id), Pg.Query.distinctOn(bucket))).sql).toContain('distinct on ("bucket")')
  expect(() => pg.render(ids.pipe(on, Q.orderBy(a.x), Q.orderBy(a.v)) as never)).toThrow("leftmost")
  expect(() => pg.render(ids.pipe(Q.orderBy(a.v), on) as never)).toThrow("leftmost")
})

test("plain DISTINCT follows each dialect's ORDER BY rules, including aliases and correlated expressions", () => {
  const key = Q.column("data__id", Type.int())
  const nested = Q.select({ data: { id: a.id } }).pipe(Q.from(a), Q.distinct())
  expect(pg.render(nested.pipe(Q.orderBy(key))).sql).toContain('order by "data__id"')
  const selected = Q.select({ n: Q.add(a.id, 1) }).pipe(Q.from(a), Q.distinct())
  expect(pg.render(selected.pipe(Q.orderBy(Q.add(a.id, 1)))).params).toEqual([1])
  expect(() => pg.render(selected.pipe(Q.orderBy(Q.add(a.id, 2))) as never)).toThrow("ORDER BY")
  const invalid = ids.pipe(Q.orderBy(a.x), Q.distinct())
  expect(() => pg.render(invalid as never)).toThrow("ORDER BY")
  expect(() => my.render(invalid as never)).toThrow("ORDER BY")
  expect(sq.render(invalid).sql).toContain("order by")
  const increment = ids.pipe(Q.distinct(), Q.orderBy(Q.add(a.id, 1)))
  expect(() => pg.render(increment as never)).toThrow("ORDER BY")
  expect(my.render(increment).sql).toContain("order by")
  expect(() => my.render(ids.pipe(Q.distinct(), Q.orderBy(Q.add(a.id, a.x))) as never)).toThrow("ORDER BY")
  const correlated = Q.scalar(Q.select({ x: a.x }))
  expect(() => my.render(ids.pipe(Q.distinct(), Q.orderBy(correlated)) as never)).toThrow("ORDER BY")
  const local = Q.scalar(Q.select({ x: a.x }).pipe(Q.from(a), Q.limit(1)))
  expect(my.render(ids.pipe(Q.distinct(), Q.orderBy(local))).sql).toContain("order by")
})

test("GROUP BY covers local calculations and complete immediate primary keys, never unrelated rows", () => {
  const pairs = T.make("pairs", { i: C.int(), j: C.int(), v: C.text() }).pipe(T.primaryKey(t => [t.i, t.j]))
  const grouped = Q.select({ n: Q.count(1), v: pairs.v }).pipe(Q.from(pairs))
  expect(pg.render(grouped.pipe(Q.groupBy(pairs.j, pairs.i))).sql).toContain("group by")
  expect(() => pg.render(grouped.pipe(Q.groupBy(pairs.i)) as never)).toThrow("GROUP BY")
  const deferred = T.make("deferred", { id: C.int(), x: C.int() }).pipe(
    PrimaryKey.make(t => t.id).pipe(Pg.PrimaryKey.deferrable)
  )
  const unique = T.make("candidate", { id: C.int().pipe(C.unique), x: C.int() })
  const derived = Q.select({ id: a.id, x: a.x }).pipe(Q.from(a), Q.as("derived"))
  const other = T.alias(a, "other")
  for (const invalid of [
    Q.select({ x: deferred.x }).pipe(Q.from(deferred), Q.groupBy(deferred.id)),
    Q.select({ x: unique.x }).pipe(Q.from(unique), Q.groupBy(unique.id)),
    Q.select({ x: derived.x }).pipe(Q.from(derived), Q.groupBy(derived.id)),
    Q.select({ x: other.x }).pipe(Q.from(a), Q.crossJoin(other), Q.groupBy(a.id)),
    Q.select({ n: Q.add(a.x, a.id) }).pipe(Q.from(a), Q.groupBy(a.x))
  ]) expect(() => pg.render(invalid as never)).toThrow("GROUP BY")
  const computed = Q.select({ n: Q.add(a.x, 1) }).pipe(Q.from(a), Q.groupBy(a.x))
  expect(pg.render(computed).sql).toContain("group by")
})

test("page bounds reject local operands, unsupported calculations and invalid dynamic numbers", () => {
  const row = Q.select({ id: a.id }).pipe(Q.limit(Q.add(a.id, 1)), Q.from(a))
  for (const renderer of [pg, my, sq]) {
    expect(() => renderer.render(row as never)).toThrow("current row")
    for (const size of [1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]) {
      expect(() => renderer.render(ids.pipe(Q.limit(size)))).toThrow()
      expect(() => renderer.render(ids.pipe(Q.offset(size)))).toThrow()
    }
  }
  const negative = ids.pipe(Q.limit(-1), Q.offset(-1))
  expect(() => pg.render(negative as never)).toThrow("Invalid LIMIT")
  expect(() => my.render(negative as never)).toThrow("Invalid LIMIT")
  expect(sq.render(negative).params).toEqual([-1, -1])
  const calculated = ids.pipe(Q.limit(Q.add(1, 1)))
  expect(pg.render(calculated).params).toEqual([1, 1])
  expect(() => my.render(calculated as never)).toThrow("integer literals")
  const update = Q.update(a, { v: "changed" })
  for (const size of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => my.render(update.pipe(My.Query.limit(size)))).toThrow("mutation LIMIT")
  }
  const mutation = Statement.make({ n: a.id }, ({ n }) => Q.delete(a).pipe(My.Query.limit(n)))
  expect(My.Compiler.compile(mutation).bind({ n: 1 }).params).toEqual([1])
  expect(() => my.render(update.pipe(My.Query.limit(Q.add(1, 2))) as never)).toThrow("mutation LIMIT")
})

test("singleton clauses reject repeats while ordering and filtering accumulate", () => {
  const on = Pg.Query.distinctOn(a.id)
  expect(() => Q.distinct()(ids.pipe(on) as never)).toThrow("DISTINCT")
  expect(() => on(ids.pipe(Q.distinct()) as never)).toThrow("DISTINCT")
  expect(() => on(ids.pipe(on) as never)).toThrow("DISTINCT")
  expect(() => Q.distinct()(ids.pipe(Q.distinct()) as never)).toThrow("DISTINCT")
  expect(() => Q.lock("share")(ids.pipe(Q.lock("update")) as never)).toThrow("LOCK")
  expect(() => Q.limit(2)(ids.pipe(Q.limit(1)) as never)).toThrow("LIMIT")
  expect(() => Q.offset(2)(ids.pipe(Q.offset(1)) as never)).toThrow("OFFSET")
  const insert = Q.insert(a, { id: 1, x: 2, v: "new" })
  expect(() => Q.onConflict("id")(insert.pipe(Q.onConflict("id")) as never)).toThrow("conflict handler")
  const foreign = T.alias(a, "unresolved")
  const unresolved = Q.update(a, { v: "x" }).pipe(Q.returning({ id: foreign.id }))
  expect(() => Q.returning({ id: a.id })(unresolved as never)).toThrow("unresolved RETURNING")
  const composed = ids.pipe(Q.where(Q.gt(a.id, 1)), Q.where(Q.lt(a.id, 3)), Q.orderBy(a.id), Q.orderBy(a.x))
  expect(pg.render(composed).sql).toContain('and ("items"."id" < $2) order by "items"."id" asc, "items"."x" asc')
})

test("DISTINCT compares complete aggregate calls, including filters and local order", () => {
  const n = Q.count(a.id)
  const positive = Aggregate.filter(Q.gt(a.x, 0))
  const negative = Aggregate.filter(Q.lt(a.x, 0))
  const pos = n.pipe(positive)
  const neg = n.pipe(negative)
  const picked = Q.select({ pos }).pipe(Q.from(a), Q.distinct())
  expect(pg.render(picked.pipe(Q.orderBy(pos))).params).toEqual([0])
  expect(pg.render(picked.pipe(Q.orderBy(Q.count(a.id).pipe(Aggregate.filter(Q.gt(a.x, 0)))))).params).toEqual([0])
  for (const term of [n, neg, n.pipe(positive, Aggregate.distinct), n.pipe(Aggregate.filter(Q.gt(a.x, 1)))]) {
    expect(() => pg.render(picked.pipe(Q.orderBy(term)) as never)).toThrow("ORDER BY")
  }
  const sorted = n.pipe(Aggregate.orderBy(a.id), Aggregate.orderBy(a.x, "desc"), positive)
  const ordered = Q.select({ sorted }).pipe(Q.from(a), Q.distinct())
  const equal = n.pipe(positive, Aggregate.orderBy(a.id, "asc"), Aggregate.orderBy(a.x, "desc"))
  expect(pg.render(ordered.pipe(Q.orderBy(equal))).params).toEqual([0])
  expect(() => pg.render(ordered.pipe(Q.orderBy(n.pipe(positive, Aggregate.orderBy(a.id), Aggregate.orderBy(a.x)))) as never))
    .toThrow("ORDER BY")
  const list = Pg.Function.arrayAgg(a.id)
  const star = Pg.Function.defineAggregate({ name: "count", parameters: [], returns: Pg.Type.int8(), nullability: "never" })
  const p25 = Pg.Function.percentileCont(0.25, a.id)
  for (const plan of [
    Q.select({ check: Q.isNotNull(pos) }).pipe(Q.from(a), Q.distinct(), Q.orderBy(Q.isNotNull(neg))),
    Q.select({ ids: list.pipe(positive) }).pipe(Q.from(a), Q.distinct(), Q.orderBy(list.pipe(negative))),
    Q.select({ n: star().pipe(positive) }).pipe(Q.from(a), Q.distinct(), Q.orderBy(star().pipe(negative))),
    Q.select({ p25 }).pipe(Q.from(a), Q.distinct(), Q.orderBy(Pg.Function.percentileCont(0.25, a.id, "desc"))),
    Q.select({ p25 }).pipe(Q.from(a), Q.distinct(), Q.orderBy(Pg.Function.percentileCont(0.75, a.id)))
  ]) expect(() => pg.render(plan as never)).toThrow("ORDER BY")
})

test("only changed DISTINCT projections use their ordinal for sorting", () => {
  const mapped = T.make("mapped", {
    id: C.int(),
    label: C.text().pipe(C.driverValueMapping({ selectSql: sql => `upper(${sql})`, fromDriver: String }))
  })
  const base = Q.select({ id: mapped.id, display: mapped.label }).pipe(
    Q.from(mapped), Q.orderBy(mapped.label, "desc"), Q.orderBy(mapped.id)
  )
  expect(pg.render(base).sql).toContain('order by "mapped"."label" desc, "mapped"."id" asc')
  const distinct = base.pipe(Q.distinct())
  expect(pg.render(distinct).sql).toContain('upper("mapped"."label") as "display" from "mapped" order by 2 desc, "mapped"."id" asc')
  expect(my.render(distinct).sql).toContain('order by 2 desc, `mapped`.`id` asc')
  const derived = distinct.pipe(Q.as("native"))
  expect(pg.render(Q.select({ id: derived.id }).pipe(Q.from(derived))).sql)
    .toContain('order by "mapped"."label" desc, "mapped"."id" asc')
})
