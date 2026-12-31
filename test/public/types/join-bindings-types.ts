import { Column, Query as Q, Table } from "effect-qb"

const nodes = Table.make("nodes", { id: Column.int(), parentId: Column.int() })
const parent = Table.alias(nodes, "parent")
const left = Table.alias(nodes, "left.child")
const right = Table.alias(nodes, "right")
const tail = Table.alias(nodes, "tail")
const foreign = Table.alias(Table.make("other", { id: Column.int() }), "parent")

const branch = Q.select({
  root: nodes.id,
  parent: parent.id,
  left: left.id,
  right: right.id,
  tail: tail.id
}).pipe(
  Q.from(nodes),
  Q.leftJoin(parent, Q.eq(nodes.parentId, parent.id)),
  Q.leftJoin(left, Q.eq(parent.id, left.parentId)),
  Q.leftJoin(right, Q.eq(parent.id, right.parentId)),
  Q.leftJoin(tail, Q.eq(left.id, tail.parentId))
)

const missing = branch.pipe(Q.where(Q.isNull(parent.id)))
declare const absent: Q.ResultRow<typeof missing>
const absentBranches: { root: number; parent: null; left: null; right: null; tail: null } = absent
// @ts-expect-error a missing parent rules out a grandchild too
const invalidTail: number = absent.tail

const found = branch.pipe(Q.where(Q.isNotNull(tail.id)))
declare const present: Q.ResultRow<typeof found>
const ancestors: { root: number; parent: number; left: number; right: number | null; tail: number } = present
// @ts-expect-error the other branch can still be absent
const invalidSibling: number = present.right

const next = Table.alias(nodes, "next")
declare const choice: boolean
const selectParent = Q.select({ id: nodes.id }).pipe(Q.from(nodes), Q.leftJoin(parent, Q.eq(nodes.parentId, parent.id)))
// @ts-expect-error a matching alias cannot hide a different physical table in a prior binding
selectParent.pipe(Q.leftJoin(next, Q.eq(next.parentId, foreign.id)))
// @ts-expect-error a conditional predicate must validate every referenced binding
selectParent.pipe(Q.leftJoin(next, choice ? Q.eq(next.parentId, foreign.id) : Q.eq(next.id, nodes.id)))

// A union of operands must keep its column and table identity paired.
const selected = choice ? parent.id : parent.parentId
const uncertain = choice ? parent.id : foreign.id
selectParent.pipe(Q.leftJoin(next, Q.eq(next.parentId, selected)))
Q.leftJoin(parent, Q.eq(selected, nodes.parentId))
// @ts-expect-error an existing alias cannot mask a different table in one operand
selectParent.pipe(Q.leftJoin(next, Q.eq(next.parentId, uncertain)))
// @ts-expect-error the incoming alias must match every alternative as well
Q.leftJoin(parent, Q.eq(uncertain, nodes.parentId))
