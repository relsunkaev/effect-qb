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
const shadow = ids.pipe(Q.with("entries"))
// @ts-expect-error A CTE cannot hide its own unqualified table.
pg.render(Q.select({ id: shadow.id }).pipe(Q.from(shadow)))
const qualified = Pg.Schema.make("accounting").table("entries", { id: Column.int() })
const scoped = Q.select({ id: qualified.id }).pipe(Q.from(qualified), Q.with("entries"))
pg.render(Q.select({ id: scoped.id }).pipe(Q.from(scoped)))
const folded = ids.pipe(Q.with("ENTRIES"))
const foldedRead = Q.select({ id: folded.id }).pipe(Q.from(folded))
pg.render(foldedRead)
// @ts-expect-error SQLite folds identifiers.
sq.render(foldedRead)
// @ts-expect-error MySQL folds CTE names.
my.render(foldedRead)

const names = Table.make("LineItems", { id: Column.int() }).pipe(Casing.withCasing("snake_case"))
const aliased = Table.alias(names, "l")
const hidden = Q.select({ id: aliased.id }).pipe(Q.from(aliased), Q.with("line_items"))
// @ts-expect-error SQL resolves the cased base name even when a table has an alias.
pg.render(Q.select({ id: hidden.id }).pipe(Q.from(hidden)))

const first = ids.pipe(Q.with("active"))
const second = Q.select({ id: base.other }).pipe(Q.from(base), Q.with("active"))
const one = Q.select({ id: first.id }).pipe(Q.from(first))
const two = Q.select({ id: second.id }).pipe(Q.from(second))
pg.render(Q.select({ id: first.id, sub: Q.scalar(one) }).pipe(Q.from(first)))
// @ts-expect-error Separate declarations occupy a single visible name.
pg.render(Q.select({ id: first.id, sub: Q.scalar(two) }).pipe(Q.from(first)))
const tokenA = Symbol()
const tokenB = Symbol()
const ownerA = Q.scoped(first, tokenA)
const ownerB = Q.scoped(Q.select({ id: base.id }).pipe(Q.from(base), Q.with("active")), tokenB)
const readA = Q.select({ id: ownerA.id }).pipe(Q.from(ownerA))
const readB = Q.select({ id: ownerB.id }).pipe(Q.from(ownerB))
pg.render(Q.select({ id: ownerA.id, nested: Q.scalar(readA) }).pipe(Q.from(ownerA)))
// @ts-expect-error Explicit distinct tokens identify otherwise identical definitions.
pg.render(Q.select({ id: ownerA.id, nested: Q.scalar(readB) }).pipe(Q.from(ownerA)))
// Nested sibling queries can independently own the same name.
pg.render(Q.select({ id: Q.scalar(one), sub: Q.scalar(two) }))
pg.render(Q.unionAll(one, two))
const otherCase = Q.select({ id: base.other }).pipe(Q.from(base), Q.with("ACTIVE"))
const caseRead = Q.select({ id: otherCase.id }).pipe(Q.from(otherCase))
const pair = Q.select({ id: first.id, value: Q.scalar(caseRead) }).pipe(Q.from(first))
pg.render(pair)
// @ts-expect-error The folded name is already taken by a different definition.
sq.render(pair)

// @ts-expect-error Transaction statements are not CTE bodies.
Q.commit().pipe(Q.with("invalid"))
// @ts-expect-error DDL statements are not CTE bodies.
Q.with(Q.createTable(base), "invalid")
// @ts-expect-error WITH RECURSIVE uses the same body grammar.
Q.withRecursive(Q.rollback(), "invalid")
const gone = Q.delete(base).pipe(Q.where(Q.eq(base.id, 1)), Q.with("gone"))
// @ts-expect-error A write without RETURNING cannot be a FROM source.
Q.from(gone)
// @ts-expect-error A join cannot read an effect-only write.
Q.crossJoin(gone)
const writeA = Q.scoped(gone, tokenA)
const writeB = Q.scoped(Q.delete(base).pipe(Q.where(Q.eq(base.id, 1)), Q.with("gone")), tokenB)
pg.render(ids.pipe(Pg.Query.withEffect(writeA), Pg.Query.withEffect(writeA)))
// @ts-expect-error A second effect with the same SQL name requires a separate CTE name.
pg.render(ids.pipe(Pg.Query.withEffect(writeA), Pg.Query.withEffect(writeB)))
// @ts-expect-error Giving a write a token does not make it readable.
Q.from(writeA)
// @ts-expect-error An inline symbol is too broad to identify the definition.
Q.scoped(gone, Symbol())
const withWrite = ids.pipe(Pg.Query.withEffect(gone))
pg.render(withWrite)
const cap: Q.CapabilitiesOfPlan<typeof withWrite> = "write"
const modifier: Q.RequirementsOf<typeof withWrite> = "modifyingCte"
// @ts-expect-error A modifying CTE requires PostgreSQL.
my.render(withWrite)
// @ts-expect-error A modifying CTE requires PostgreSQL.
sq.render(withWrite)
// @ts-expect-error A readable SELECT cannot be attached as an unreferenced write.
Pg.Query.withEffect(first)
const mysqlOnly = Table.make("my", { n: My.Column.custom(Schema.Number, My.Type.tinyint()) })
const removeMy = Q.delete(mysqlOnly).pipe(Q.with("removed"))
// @ts-expect-error A CTE cannot mask an incompatible dialect.
Pg.Query.withEffect(removeMy)
const returning = Q.delete(base).pipe(Q.returning({ id: base.id }), Q.with("gone"))
pg.render(Q.select({ id: returning.id }).pipe(Q.from(returning)))
const prepared = Statement.make({ id: Column.int() }, ({ id }) => {
  const pending = Q.delete(base).pipe(Q.where(Q.eq(base.id, id)), Q.with("delete_one"))
  return Q.select({ marker: Q.literal(7) }).pipe(Pg.Query.withEffect(pending))
})
Pg.Compiler.compile(prepared).bind({ id: 1 })
// @ts-expect-error A write CTE's input remains required.
Pg.Compiler.compile(prepared).bind({})

const seed = Q.select({ n: Q.literal(1) })
const recursive = Q.withRecursive(seed, "seq", self => {
  const step = Q.select({ n: Function.add(self.n, 1) }).pipe(Q.from(self), Q.where(Q.lt(self.n, 3)))
  // @ts-expect-error Only the enclosing definition provides the self reference.
  pg.render(step)
  // @ts-expect-error The executor has the same scope restriction as the renderer.
  Pg.Executor.make().execute(step)
  // @ts-expect-error A nested expression does not discharge the reference.
  sq.render(Q.select({ n: Q.scalar(step) }))
  return step
})
const sequence = Q.select({ n: recursive.n }).pipe(Q.from(recursive))
pg.render(sequence)
my.render(sequence)
sq.render(sequence)
// @ts-expect-error Escaping the CTE body must not expose the original step.
pg.render(recursive.plan)

const labels = Q.select({ n: base.label }).pipe(Q.from(base))
// @ts-expect-error Both values are strings in JS, but native text and UUID are incompatible.
Q.withRecursive(labels, "bad", self => Q.select({ n: base.ref }).pipe(Q.from(self), Q.crossJoin(base)))
// @ts-expect-error A loop cannot reference itself through a scalar query.
Q.withRecursive(seed, "nested", self => Q.select({ n: Q.literal(2) }).pipe(Q.where(Q.exists(Q.select({ n: self.n }).pipe(Q.from(self))))))
// @ts-expect-error An aggregate in the scope that reads the working table is illegal.
Q.withRecursive(seed, "agg", self => Q.select({ n: Q.coalesce(Q.max(self.n), Q.literal(2)) }).pipe(Q.from(self)))
// @ts-expect-error A derived table cannot hide an aggregate over the working table.
Q.withRecursive(seed, "agg", self => {
  const inner = Q.select({ n: Q.coalesce(Q.max(self.n), Q.literal(2)) }).pipe(Q.from(self), Q.as("input"))
  return Q.select({ n: inner.n }).pipe(Q.from(inner))
})
const legalAggregate = Q.withRecursive(seed, "agg", self => {
  const inner = Q.select({ n: self.n }).pipe(Q.from(self), Q.as("input"))
  return Q.select({ n: Q.coalesce(Q.max(inner.n), Q.literal(2)) }).pipe(Q.from(inner))
})
pg.render(Q.select({ n: legalAggregate.n }).pipe(Q.from(legalAggregate)))
// @ts-expect-error Recursive inputs cannot be duplicated in a compound step.
Q.withRecursive(seed, "twice", self => {
  const row = Q.select({ n: self.n }).pipe(Q.from(self))
  return Q.unionAll(row, row)
})
const scopedStep = Q.withRecursive(seed, "outer", self => {
  const inner = Q.select({ n: self.n }).pipe(Q.from(self), Q.where(Q.lt(self.n, 3)), Q.as("inner"))
  return Q.select({ n: Function.add(inner.n, 1) }).pipe(Q.from(inner))
})
const derived = Q.select({ n: scopedStep.n }).pipe(Q.from(scopedStep))
pg.render(derived)
// @ts-expect-error SQLite forbids nested recursive sources.
sq.render(derived)
// @ts-expect-error MySQL forbids nested recursive sources.
my.render(derived)

const paged = Q.withRecursive(seed, "paged", self => Q.select({ n: self.n }).pipe(Q.from(self), Q.limit(2)))
const pagedRead = Q.select({ n: paged.n }).pipe(Q.from(paged))
pg.render(pagedRead)
// @ts-expect-error MySQL rejects LIMIT in the parenthesized recursive query block.
my.render(pagedRead)
// @ts-expect-error SQLite's compound operand would require a wrapping subquery.
sq.render(pagedRead)

const grouped = Q.withRecursive(seed, "grouped", self => Q.select({ n: self.n }).pipe(Q.from(self), Q.groupBy(self.n)))
const groupedRead = Q.select({ n: grouped.n }).pipe(Q.from(grouped))
pg.render(groupedRead)
// @ts-expect-error SQLite rejects recursive grouping.
sq.render(groupedRead)
// @ts-expect-error MySQL rejects recursive grouping.
my.render(groupedRead)
const optional = Q.withRecursive(seed, "optional", self =>
  Q.select({ n: Q.literal(2) }).pipe(Q.from(base), Q.leftJoin(self, Q.eq(self.n, base.id)))
)
const optionalRead = Q.select({ n: optional.n }).pipe(Q.from(optional))
sq.render(optionalRead)
// @ts-expect-error PostgreSQL rejects the recursive input on the nullable side of a join.
pg.render(optionalRead)
// @ts-expect-error MySQL requires a preserved-side recursive input.
my.render(optionalRead)

const ordered = Q.withRecursive(seed, "ordered", self => Q.select({ n: self.n }).pipe(Q.from(self), Q.orderBy(self.n)))
const orderedRead = Q.select({ n: ordered.n }).pipe(Q.from(ordered))
pg.render(orderedRead)
// @ts-expect-error MySQL recursive terms cannot specify ORDER BY.
my.render(orderedRead)
const dedup = Q.withRecursive(seed, "dedup", self => Q.select({ n: self.n }).pipe(Q.from(self), Q.distinct()))
const dedupRead = Q.select({ n: dedup.n }).pipe(Q.from(dedup))
pg.render(dedupRead)
sq.render(dedupRead)
// @ts-expect-error MySQL rejects SELECT DISTINCT inside a recursive term.
my.render(dedupRead)

const intersecting = Q.withRecursive(seed, "intersecting", self =>
  Q.intersect(seed, Q.select({ n: self.n }).pipe(Q.from(self)))
)
pg.render(Q.select({ n: intersecting.n }).pipe(Q.from(intersecting)))
const subtracting = Q.withRecursive(seed, "subtraction", self =>
  Q.except(Q.select({ n: self.n }).pipe(Q.from(self)), seed)
)
pg.render(Q.select({ n: subtracting.n }).pipe(Q.from(subtracting)))
// @ts-expect-error PostgreSQL disallows a self reference on the right of EXCEPT.
Q.withRecursive(seed, "except_right", self => Q.except(seed, Q.select({ n: self.n }).pipe(Q.from(self))))
// @ts-expect-error INTERSECT ALL prohibits a recursive input on either side.
Q.withRecursive(seed, "all", self => Q.intersectAll(Q.select({ n: self.n }).pipe(Q.from(self)), seed))

const windowed = Q.withRecursive(seed, "win", self =>
  Q.select({ n: Q.coalesce(Q.over(Q.max(self.n)), Q.literal(2)) }).pipe(Q.from(self))
)
const windows = Q.select({ n: windowed.n }).pipe(Q.from(windowed))
pg.render(windows)
// @ts-expect-error Recursive windows require PostgreSQL.
sq.render(windows)
// @ts-expect-error Recursive windows require PostgreSQL.
my.render(windows)

const small = Table.make("tiny", { id: Pg.Column.int2() })
const narrow = Q.select({ n: small.id }).pipe(Q.from(small))
const wide = Q.withRecursive(narrow, "wide", self =>
  Q.select({ n: base.id }).pipe(Q.from(self), Q.crossJoin(base))
)
// @ts-expect-error PostgreSQL requires the starting SQL type to match the promoted recursive column.
pg.render(Q.select({ n: wide.n }).pipe(Q.from(wide)))


const amount = Q.select({ value: Q.literal(1) }).pipe(Q.with("amount"))
const localWith = Q.withRecursive(seed, "seq", self =>
  Q.select({ n: Function.add(self.n, amount.value) }).pipe(Q.from(self), Q.crossJoin(amount))
)
const localRead = Q.select({ n: localWith.n }).pipe(Q.from(localWith))
pg.render(localRead)
my.render(localRead)
// @ts-expect-error SQLite would wrap the local WITH in a subquery around the recursive input.
sq.render(localRead)
