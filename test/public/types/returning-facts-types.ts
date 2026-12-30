import { Column, Query as Q, Table } from "effect-qb"

const a = Table.make("a", {
  id: Column.int().pipe(Column.primaryKey),
  n: Column.int(),
  v: Column.text().pipe(Column.nullable),
  computed: Column.int().pipe(Column.generated(Q.literal(1)))
})
const b = Table.alias(a, "b")
const c = Table.alias(a, "c")

const updated = Q.update(a, { n: 2, v: null }).pipe(
  Q.where(Q.and(Q.eq(a.id, 3), Q.eq(a.n, 1), Q.isNotNull(a.v), Q.eq(a.computed, 4))),
  Q.returning({ n: a.n, v: a.v, id: a.id, computed: a.computed })
)
const after: Q.ResultRow<typeof updated> = { n: 2, v: null, id: 3, computed: 1 }
// @ts-expect-error The untouched id is still constrained.
const changedId: Q.ResultRow<typeof updated> = { ...after, id: 2 }
// @ts-expect-error The assigned field is no longer guaranteed to hold the filter value.
const oldValue: 1 = after.n

const lateFilter = Q.update(a, { v: "new" }).pipe(Q.returning({ v: a.v }), Q.where(Q.isNull(a.v)))
const newRow: Q.ResultRow<typeof lateFilter> = { v: "new" }
const deleted = Q.delete(a).pipe(Q.where(Q.eq(a.n, 1)), Q.returning({ n: a.n }))
// @ts-expect-error DELETE still returns the filtered row.
const other: Q.ResultRow<typeof deleted> = { n: 2 }

const joined = Q.select({ n: a.n }).pipe(
  Q.from(a),
  Q.innerJoin(b, Q.and(Q.eq(a.id, b.id), Q.eq(a.n, 2)))
)
declare const matched: Q.ResultRow<typeof joined>
const two: 2 = matched.n
const right = joined.pipe(Q.rightJoin(c, Q.eq(b.id, c.id)))
const full = joined.pipe(Q.fullJoin(c, Q.eq(b.id, c.id)))
const rightOnly: Q.ResultRow<typeof right> = { n: null }
const unmatched: Q.ResultRow<typeof full> = { n: null }
// @ts-expect-error An unmatched right-hand row has no a.n.
const alwaysTwo: 2 = rightOnly.n

const filtered = joined.pipe(Q.where(Q.eq(a.n, 2)), Q.rightJoin(c, Q.eq(b.id, c.id)))
// @ts-expect-error WHERE applies to the final rows even if added before RIGHT JOIN.
const missing: Q.ResultRow<typeof filtered> = { n: null }
const early = Q.select({ n: a.n }).pipe(
  Q.from(a), Q.where(Q.eq(a.n, 2)), Q.innerJoin(b, Q.eq(a.id, b.id)), Q.fullJoin(c, Q.eq(b.id, c.id))
)
declare const kept: Q.ResultRow<typeof early>
const stillTwo: 2 = kept.n
