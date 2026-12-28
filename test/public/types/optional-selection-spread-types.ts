import { Column, Query as Q, Selection, Table } from "effect-qb"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<A extends true> = A

declare const include: boolean
const parents = Table.make("parents", { id: Column.int() })
const children = Table.make("children", { id: Column.int(), name: Column.text() })
const child = Selection.optional(children.id, { id: children.id })
const partial = Q.includeIf(include, child)

// A conditional spread of the group itself makes the presence test optional.
// @ts-expect-error a projected object could become null despite its required value
Q.select({ child: { ...Q.includeIf(include, Selection.optional(children.id, { id: children.id })), value: parents.id } })
// @ts-expect-error a conditional spread cannot turn the entire result row into a group
Q.select({ ...partial, value: parents.id })
// @ts-expect-error RETURNING shares the nested selection rules
Q.returning({ parent: { child: { ...partial, value: parents.id } } })
// @ts-expect-error RETURNING also requires a non-null root
Q.returning({ ...partial, value: children.id })
// @ts-expect-error no branch of a root selection may be an optional group
Q.select(include ? child : { value: parents.id })
// @ts-expect-error a spread must not replace an ordinary expression with a presence bit
Q.select({ child: { $present: Q.isNotNull(parents.id), ...partial, value: parents.id } })

// Ordinary conditional fields and a user-defined $present stay independent.
const ordinary = {
  value: parents.id,
  ...Q.includeIf(include, { label: children.name, $present: Q.isNotNull(children.id) })
}
const read = Q.select(ordinary).pipe(Q.from(parents), Q.leftJoin(children, Q.eq(parents.id, children.id)))
type OrdinaryRow = Assert<Equal<Q.ResultRow<typeof read>, {
  readonly value: number; readonly label?: string | null; readonly $present?: boolean
}>>

// Include the entire group under a key or vary the fields inside it.
const wrapped = Q.select({
  parent: parents.id,
  ...Q.includeIf(include, { child }),
  details: Selection.optional(children.id, { id: children.id, ...Q.includeIf(include, { name: children.name }) })
}).pipe(Q.from(parents), Q.leftJoin(children, Q.eq(parents.id, children.id)))
type WrappedRow = Assert<Equal<Q.ResultRow<typeof wrapped>, {
  readonly parent: number
  readonly child?: { readonly id: number } | null
  readonly details: { readonly id: number; readonly name?: string } | null
}>>

const staticSpread = Q.select({
  child: { ...Q.includeIf(true, child), value: parents.id },
  owner: { ...Q.includeIf(false, child), value: parents.id }
}).pipe(Q.from(parents), Q.leftJoin(children, Q.eq(parents.id, children.id)))
type StaticRow = Assert<Equal<Q.ResultRow<typeof staticSpread>, {
  readonly child: { readonly id: number; readonly value: number } | null
  readonly owner: { readonly value: number }
}>>
