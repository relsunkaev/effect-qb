import { Column, Index, PrimaryKey, Query, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const base = Table.make("inventory", { code: Column.text(), amount: Column.int(), store: Column.int() })
const row = { code: "x", amount: 1, store: 2 }
const indexed = base.pipe(Index.make(t => t.code).pipe(
  Pg.Index.uniqueIndex, Pg.Index.key(t => t.amount, { order: "desc" })
))
Pg.Bulk.upsert(indexed, [row], { target: "amount" })
Query.upsert(indexed, row, "amount")
Query.insert(indexed, row).pipe(Query.onConflict("amount"))
// @ts-expect-error key() replaced code with amount
Pg.Bulk.upsert(indexed, [row], { target: "code" })
// @ts-expect-error key() replaced code with amount for ordinary inserts too
Query.insert(indexed, row).pipe(Query.onConflict("code"))
// @ts-expect-error the table is still concrete after an index transform
Pg.Bulk.upsert(indexed, [row], { target: "missing" })
// @ts-expect-error unknown columns stay inaccessible on the table
indexed.missing

// Give a detached selector its table context once, before applying transforms.
const replaceKey = Index.make((t: typeof base) => t.code).pipe(
  Pg.Index.uniqueIndex, Pg.Index.key(t => t.amount)
)
const detached = base.pipe(replaceKey)
Pg.Bulk.upsert(detached, [row], { target: "amount" })
// @ts-expect-error a detached index also uses the replacement column
Query.upsert(detached, row, "code")

base.pipe(Index.make(t => t.code).pipe(
  Pg.Index.uniqueIndex,
  // @ts-expect-error the selector also sees the concrete table
  Pg.Index.key(t => t.missing)
))

const composite = base.pipe(Index.make(t => t.code).pipe(
  Pg.Index.keys(t => [{ column: t.amount }, { column: t.store, order: "asc" }]),
  Pg.Index.uniqueIndex
))
Pg.Bulk.upsert(composite, [row], { target: ["store", "amount"] })
Query.upsert(composite, row, ["amount", "store"])
// @ts-expect-error the whole replacement tuple is required
Pg.Bulk.upsert(composite, [row], { target: "store" })
// @ts-expect-error keys() replaced the original key
Query.upsert(composite, row, "code")

const expression = base.pipe(Index.make((t: typeof base) => t.code).pipe(
  Pg.Index.uniqueIndex,
  Pg.Index.keys((t: typeof base) => [{ column: t.amount }, { expression: Pg.Function.lower(t.code) }])
))
// @ts-expect-error an expression index cannot arbitrate the original plain column
Query.upsert(expression, row, "code")
// @ts-expect-error omitting the expression from a composite key is invalid
Pg.Bulk.upsert(expression, [row], { target: "amount" })

const opts = { deferrable: true }
declare const maybe: { readonly deferrable?: boolean }
const constraints = Table.make("constraints", {
  a: Column.int().pipe(Pg.Column.unique.options(opts)),
  b: Column.int().pipe(Pg.Column.unique.options(maybe)),
  c: Column.int().pipe(Pg.Column.unique.options({ name: "immediate" })),
  d: Column.int().pipe(Pg.Column.unique.options({ deferrable: false })),
  e: Column.int().pipe(Column.unique),
  f: Column.int().pipe(Column.unique.options({ name: "portable" }))
})
const data = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }
Query.upsert(constraints, data, "c")
Query.upsert(constraints, data, "d")
Pg.Bulk.upsert(constraints, [data], { target: "e" })
Pg.Bulk.upsert(constraints, [data], { target: "f" })
// @ts-expect-error a widened boolean can be true
Query.upsert(constraints, data, "a")
// @ts-expect-error a widened boolean can be true
Pg.Bulk.upsert(constraints, [data], { target: "a" })
// @ts-expect-error optional deferrability must also be proven safe
Pg.Bulk.upsert(constraints, [data], { target: "b" })

const deferred = base.pipe(
  PrimaryKey.make((t: typeof base) => t.amount).pipe(Pg.PrimaryKey.deferrable),
  Unique.make((t: typeof base) => t.code).pipe(Pg.Unique.initiallyDeferred)
)
// @ts-expect-error a deferrable primary key cannot arbitrate a conflict
Query.upsert(deferred, row, "amount")
// @ts-expect-error a deferrable unique key cannot arbitrate a conflict
Pg.Bulk.upsert(deferred, [row], { target: "code" })

class Products extends Table.Class<Products>("products")({ code: Column.text(), amount: Column.int() }) {
  static override readonly [Table.options] = [
    Table.option({ kind: "unique", columns: ["code"] }),
    Table.option({ kind: "unique", columns: ["amount"], deferrable: opts.deferrable })
  ] as const
}
Query.upsert(Products, { code: "a", amount: 1 }, "code")
// @ts-expect-error the immediate constraint does not make the other, potentially deferrable, key usable
Query.upsert(Products, { code: "a", amount: 1 }, "amount")

const collision = constraints.pipe(
  Index.make(t => t.c).pipe(Pg.Index.uniqueIndex, Pg.Index.key((t: typeof constraints) => t.a))
)
// @ts-expect-error a second immediate index cannot hide a possibly deferrable constraint
Pg.Bulk.upsert(collision, [data], { target: "a" })
Query.upsert(collision, data, "c")
const overlap = base.pipe(
  Unique.make((t: typeof base) => [t.amount, t.store] as const).pipe(Pg.Unique.deferrable),
  Index.make((t: typeof base) => [t.store, t.amount] as const).pipe(Pg.Index.uniqueIndex)
)
// @ts-expect-error PostgreSQL infers both keys regardless of their column order
Query.upsert(overlap, row, ["amount", "store"])
