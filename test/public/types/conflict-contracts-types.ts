import { Column, Index, Query as Q, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("items", {
  id: Column.int().pipe(Column.primaryKey),
  sku: Column.text(),
  count: Column.int(),
  alt: Column.text().pipe(Column.nullable)
})
const row = { id: 1, sku: "book", count: 1 }
const insert = Q.insert(items, row)
const mixed = { constraint: "managed", columns: "id", where: true } as const
// @ts-expect-error A named arbiter never accepts columns or a predicate.
Pg.Query.onConflict(mixed)
// @ts-expect-error No predicate with ON CONSTRAINT.
Pg.Query.onConflict({ constraint: "managed", where: false })
// @ts-expect-error Presence of a second form counts even with an undefined value.
Pg.Query.onConflict({ constraint: "managed", columns: undefined })
// @ts-expect-error SQLite has no ON CONSTRAINT form.
Sq.Query.onConflict({ columns: "id", constraint: undefined })
// @ts-expect-error A valid alternative cannot conceal a mixed target.
Pg.Query.onConflict(Math.random() < 0.5 ? mixed : { constraint: "managed" } as const)
insert.pipe(Pg.Query.onConflict({ constraint: "managed" }))
// @ts-expect-error An earlier conflict clause cannot be overwritten.
insert.pipe(Q.onConflict("id"), Pg.Query.onConflict({ constraint: "managed" }))
// @ts-expect-error Upsert also supplies a handler.
Q.upsert(items, row, "id").pipe(Q.onConflict("id"))

const predicate = Q.gt(items.count, 0)
const stock = items.pipe(
  Unique.make((t: typeof items) => t.sku).pipe(Unique.named("by_sku")),
  Index.make((t: typeof items) => t.alt).pipe(Index.named("positive"), Pg.Index.uniqueIndex, Pg.Index.where(predicate))
)
const named = Pg.Query.conflictConstraint(stock, "by_sku")
const partial = Pg.Query.conflictIndex(stock, "positive")
const fields: readonly ["alt"] = partial.columns
const exactPredicate: typeof predicate = partial.where
const name: "positive" = partial.index
const add = Q.insert(stock, row)
Pg.Renderer.make().render(add.pipe(Pg.Query.onConflict(named)))
Pg.Renderer.make().render(add.pipe(Pg.Query.onConflict(partial, { update: { count: 3 } })))
Sq.Renderer.make().render(add.pipe(Sq.Query.onConflict(Sq.Query.conflictIndex(stock, "positive"))))
// @ts-expect-error Explicit closed schema disallows external names.
Pg.Query.conflictConstraint(stock, "managed")
// @ts-expect-error A unique index is not a named constraint.
Pg.Query.conflictConstraint(stock, "positive")
// @ts-expect-error An actual constraint is not a named index.
Pg.Query.conflictIndex(stock, "by_sku")
const deferred = items.pipe(Unique.make((t: typeof items) => t.alt).pipe(Unique.named("delayed"), Pg.Unique.deferrable))
// @ts-expect-error A known deferrable constraint cannot arbitrate.
Pg.Query.conflictConstraint(deferred, "delayed")
// @ts-expect-error This table has no partial unique index.
insert.pipe(Pg.Query.onConflict(partial))
// @ts-expect-error A partial-index reference also fixes its predicate.
add.pipe(Pg.Query.onConflict({ ...partial, where: Q.lt(items.count, 0) }))
// @ts-expect-error A closed reference retains its declared name even after a spread.
add.pipe(Pg.Query.onConflict({ ...named, constraint: "other" }))
// @ts-expect-error The table could lack this named constraint.
Pg.Query.conflictConstraint(Math.random() < 0.5 ? items : stock, "by_sku")
const external = Pg.Query.externalConflictIndex(items, ["alt"], predicate)
Pg.Renderer.make().render(insert.pipe(Pg.Query.onConflict(external)))
// @ts-expect-error A managed external index still names local columns.
Pg.Query.externalConflictIndex(items, ["missing"], predicate)

const update = My.Query.onDuplicateKeyUpdate({ count: Q.excluded(items.count) })
const anyKey = insert.pipe(update)
My.Renderer.make().render(anyKey)
My.Renderer.make().render(insert.pipe(My.Query.insertIgnore))
// @ts-expect-error The explicit any-key action is MySQL-only.
Pg.Renderer.make().render(anyKey)
// @ts-expect-error IGNORE suppresses errors, not just key conflicts.
Sq.Renderer.make().render(insert.pipe(My.Query.insertIgnore))
// @ts-expect-error A second action cannot erase INSERT IGNORE.
insert.pipe(My.Query.insertIgnore, update)
// @ts-expect-error MySQL checks the actual update target.
insert.pipe(My.Query.onDuplicateKeyUpdate({ count: "invalid" }))
// @ts-expect-error Empty updates cannot silently become INSERT IGNORE.
My.Query.onDuplicateKeyUpdate({})

const updating = { target: "id", update: { count: 2 }, checkDuplicateKeys: true } as const
const sameKey = [{ ...row, id: 1 }, { ...row, id: 1 }] as const
// @ts-expect-error The same primary key would update twice in one statement.
Pg.Bulk.upsert(items, sameKey, updating)
// @ts-expect-error Column projections preserve the single-statement proof.
Pg.Bulk.upsert(items, sameKey, { ...updating, returning: { sku: items.sku } })
Pg.Bulk.upsert(items, sameKey, { ...updating, maxParameters: 4 })
Pg.Bulk.upsert(items, sameKey, { ...updating, maxParameters: 6 })
// @ts-expect-error The last two rows are in the same two-row statement.
Pg.Bulk.upsert(items, [{ ...row, id: 1 }, { ...row, id: 2 }, ...sameKey], { ...updating, maxParameters: 7 })
Pg.Bulk.upsert(items, [{ ...row, id: 1 }, { ...row, id: 2 }, { ...row, id: 1 }], { ...updating, maxParameters: 7 })
Pg.Bulk.upsert(items, sameKey, { target: "id", checkDuplicateKeys: true })
Pg.Bulk.upsert(items, sameKey, { target: "id", update: updating.update })
Pg.Bulk.upsert(items, [{ ...row, id: 1 }, { ...row, id: 1, alt: "alt" }], updating)
Pg.Bulk.upsert(items, [{ ...row, id: 1 }, { ...row, id: 2 }], updating)
Pg.Bulk.upsert(items, [row, row], updating)
const variableRow = Math.random() < 0.5 ? { ...row, id: 1 } as const : { ...row, id: 2 } as const
Pg.Bulk.upsert(items, [variableRow, { ...row, id: 1 }], updating)
const pair = items.pipe(Unique.make((t: typeof items) => [t.alt, t.sku] as const))
const byPair = { ...updating, target: ["sku", "alt"] } as const
// @ts-expect-error A complete composite key recurs.
Pg.Bulk.upsert(pair, [{ ...row, sku: "book", alt: "a" }, { ...row, sku: "book", alt: "a" }], byPair)
Pg.Bulk.upsert(pair, [{ ...row, sku: "book", alt: null }, { ...row, sku: "book", alt: null }], byPair)
Pg.Bulk.upsert(pair, [{ ...row, sku: "book", alt: "A" }, { ...row, sku: "book", alt: "a" }], byPair)
// Custom equality stays with the database.
const collated = items.pipe(Index.make((t: typeof items) => t.sku).pipe(Pg.Index.uniqueIndex,
  Pg.Index.keys(t => [{ column: t.sku, collation: "C" }])))
Pg.Bulk.upsert(collated, [{ ...row, sku: "a" }, { ...row, sku: "a" }], { ...updating, target: "sku" })
const equalNulls = items.pipe(Unique.make((t: typeof items) => t.alt).pipe(Pg.Unique.nullsNotDistinct))
Pg.Bulk.upsert(equalNulls, [{ ...row, alt: null }], { ...updating, target: "alt" })
// @ts-expect-error NULLS NOT DISTINCT changes null-key equality.
Pg.Bulk.upsert(equalNulls, [{ ...row, alt: null }, { ...row, alt: null }], { ...updating, target: "alt" })

const literalRows = Q.values(sameKey)
const check = Pg.Query.onConflict("id", { update: { count: 1 }, checkDuplicateKeys: true })
// @ts-expect-error A tuple of identical keys is one INSERT.
Q.insert(items).pipe(Q.from(literalRows), check)
// @ts-expect-error Handler order does not bypass the check.
Q.insert(items).pipe(check, Q.from(literalRows))
Q.insert(items).pipe(Q.from(literalRows), Pg.Query.onConflict("id"))
Q.insert(items).pipe(Q.from(Q.values([variableRow, { ...row, id: 1 }] as const)), check)
Q.insert(items).pipe(Q.from(Q.values([{ ...row, id: 1 }, { ...row, id: 2 }] as const)), check)
const valuesBySku = Q.values([{ ...row, sku: "abc" }, { ...row, sku: "abc" }] as const)
// @ts-expect-error Declared constraint identifies the actual keys.
Q.insert(stock).pipe(Q.from(valuesBySku), Pg.Query.onConflict(named, { update: { count: 1 }, checkDuplicateKeys: true }))
