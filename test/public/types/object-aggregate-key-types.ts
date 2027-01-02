import { Aggregate, Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const pg = Pg.Renderer.make()
const a = Table.make("aggregate_left", { id: Column.int(), label: Column.text() })
const b = Table.make("aggregate_right", { id: Column.int(), label: Column.text() })
const match = Q.eq(a.id, b.id)
const joined = Q.leftJoin(b, match)
const from = Q.from(a)
const present = Q.isNotNull(b.id)
const byB = Pg.Function.jsonObjectAgg(b.id, a.label)
const byA = Pg.Function.jsonbObjectAgg(a.id, b.label)
const left = Q.select({ values: byB }).pipe(from, joined)
const right = Q.select({ values: byA }).pipe(from, Q.rightJoin(b, match))
const full = Q.select({ a: byA, b: byB }).pipe(from, Q.fullJoin(b, match))

// @ts-expect-error Required columns become NULL for the unmatched side of a LEFT JOIN.
pg.render(left)
// @ts-expect-error Even an ON condition that excludes null keys admits unmatched rows.
pg.render(Q.select({ values: byB }).pipe(from, Q.leftJoin(b, Q.and(match, Q.eq(a.id, 3)))))
// @ts-expect-error The original source becomes optional under a RIGHT JOIN.
pg.render(right)
// @ts-expect-error A FULL JOIN can leave either aggregate key null.
pg.render(full)
// @ts-expect-error Proving one side present cannot protect the other side.
pg.render(full.pipe(Q.where(present)))
// @ts-expect-error The compiler enforces the same guard.
Pg.Compiler.compile(left)
// @ts-expect-error An executor cannot prepare a plan with an invalid key.
Pg.Executor.make().prepare(left)
// @ts-expect-error An unrelated filter cannot protect the key.
pg.render(left.pipe(Q.where(Q.gt(a.id, 1))))
// @ts-expect-error The aggregate can still see unmatched rows on one branch.
pg.render(left.pipe(Q.where(Q.or(present, Q.eq(a.id, 1)))))
// @ts-expect-error A filter on a sibling aggregate never refines this aggregate.
pg.render(Q.select({ first: byB, second: byB.pipe(Aggregate.filter(present)) }).pipe(from, joined))
// @ts-expect-error FILTER must establish that the key is non-null.
pg.render(Q.select({ values: byB.pipe(Aggregate.filter(Q.gt(a.id, 0))) }).pipe(from, joined))
// @ts-expect-error Selecting just the unmatched rows always produces NULL keys.
pg.render(Q.select({ values: byB.pipe(Aggregate.filter(Q.isNull(b.id))) }).pipe(from, joined))
// @ts-expect-error An aggregate referenced only by HAVING must also have valid keys.
pg.render(Q.select({ n: Q.count(a.id) }).pipe(from, joined, Q.having(Q.isNotNull(byB))))
// @ts-expect-error A window still admits unmatched rows.
pg.render(Q.select({ values: Q.over(byB) }).pipe(from, joined))
// @ts-expect-error A JSON wrapper does not change the key requirement.
pg.render(Q.select({ values: Pg.Jsonb.buildObject({ nested: byB }) }).pipe(from, joined))
// @ts-expect-error A non-projected aggregate used for ordering still receives unmatched rows.
pg.render(Q.select({ n: Q.count(a.id) }).pipe(from, joined, Q.orderBy(Pg.Function.jsonbObjectAgg(b.id, a.label))))

pg.render(Q.select({ values: byA }).pipe(from, joined))
pg.render(Q.select({ values: byB }).pipe(from, Q.innerJoin(b, match)))
pg.render(left.pipe(Q.where(present)))
pg.render(left.pipe(Q.where(Q.gt(b.id, 1))))
pg.render(left.pipe(Q.where(Q.isNotNull(b.label))))
pg.render(left.pipe(Q.where(false)))
pg.render(Q.select({ values: byB.pipe(Aggregate.filter(Q.literal(false))) }).pipe(from, joined))
pg.render(right.pipe(Q.where(Q.isNotNull(a.id))))
pg.render(full.pipe(Q.where(Q.and(present, Q.isNotNull(a.id)))))
const filtered = byB.pipe(Aggregate.filter(present))
pg.render(Q.select({ values: filtered }).pipe(from, joined))
pg.render(Q.select({ values: byB.pipe(Aggregate.filter(Q.isNotNull(b.label))) }).pipe(from, joined))
pg.render(Q.select({ values: byB.pipe(Aggregate.orderBy(a.id), Aggregate.filter(present)) }).pipe(from, joined))
pg.render(Q.select({ values: Q.over(filtered) }).pipe(from, joined))
const fallback = Pg.Function.jsonObjectAgg(Q.coalesce(b.id, Q.literal(0)), b.label)
pg.render(Q.select({ values: fallback }).pipe(from, joined))

const ordered = Pg.Function.jsonbObjectAgg(b.id, a.label).pipe(Aggregate.filter(present))
pg.render(Q.select({ n: Q.count(a.id) }).pipe(from, joined, Q.orderBy(ordered)))
const inner = Q.select({ value: byB })
const borrowed = Q.select({ value: Q.scalar(inner) }).pipe(from, joined)
// @ts-expect-error An aggregate in a scalar subquery can still belong to the outer query.
pg.render(borrowed)
pg.render(borrowed.pipe(Q.where(present)))
const local = Table.alias(a, "local")
const mixed = Q.select({ value: Pg.Function.jsonbObjectAgg(b.id, local.label) }).pipe(Q.from(local))
// @ts-expect-error A local value does not protect a borrowed key.
pg.render(Q.select({ value: Q.scalar(mixed) }).pipe(from, joined))
pg.render(Q.select({ value: Q.scalar(mixed.pipe(Q.where(present))) }).pipe(from, joined))
const shadowed = Q.select({ value: Pg.Function.jsonbObjectAgg(b.id, b.label) }).pipe(Q.from(b))
pg.render(Q.select({ value: Q.scalar(shadowed) }).pipe(from, joined))
declare const condition: boolean
// @ts-expect-error Conditional filtering leaves a branch with an unsafe key.
pg.render(left.pipe(Q.when(condition, Q.where(present))))
