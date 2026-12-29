import * as Stream from "effect/Stream"
import { Column, Index, PrimaryKey, Query, Selection, Table, Unique } from "effect-qb"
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

const namedIndex = base.pipe(Index.make(t => t.code).pipe(
  Index.named("stock_idx"), Pg.Index.using("btree"), Pg.Index.uniqueIndex, Pg.Index.key(t => t.store)
))
Query.upsert(namedIndex, row, "store")
// @ts-expect-error a long option pipe still replaces its original key
Pg.Bulk.upsert(namedIndex, [row], { target: "code" })

const immediateIndex = Index.make((t: typeof base) => t.store).pipe(Pg.Index.uniqueIndex)
const ambiguousUnique = base.pipe(Unique.make(t => t.store).pipe(Pg.Unique.deferrable), immediateIndex)
const ambiguousPrimary = base.pipe(PrimaryKey.make(t => t.store).pipe(Pg.PrimaryKey.deferrable), immediateIndex)
// @ts-expect-error an unannotated deferrable key must not disappear from the target check
Query.upsert(ambiguousUnique, row, "store")
// @ts-expect-error ordinary conflict clauses apply the same rule
Query.insert(ambiguousUnique, row).pipe(Query.onConflict("store"))
// @ts-expect-error a deferrable primary key also conflicts with the immediate index
Pg.Bulk.upsert(ambiguousPrimary, [row], { target: "store" })
const independentKey = base.pipe(Unique.make((t: typeof base) => t.code).pipe(Pg.Unique.deferrable), immediateIndex)
Query.upsert(independentKey, row, "store")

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

const archived = Pg.Schema.make("archive").table("inventory", { code: Column.text(), amount: Column.int(), store: Column.int() })
const index = Index.make((t: typeof base) => t.code)
// @ts-expect-error captured selectors cannot refer to a different schema
base.pipe(Index.make(() => archived.amount))
// @ts-expect-error a composite selector must refer to one schema
base.pipe(Unique.make(() => [archived.amount, base.store] as const))
const shadow = Table.alias(Table.make("other", { code: Column.text() }), "inventory")
// @ts-expect-error reusing the table name as an alias does not change which table owns a column
base.pipe(Index.make(() => shadow.code))
// @ts-expect-error a replacement key must belong to this table even when both names match
index.pipe(Pg.Index.uniqueIndex, Pg.Index.key(() => archived.amount))
// @ts-expect-error mixed-schema keys cannot provide a local conflict target
base.pipe(index.pipe(Pg.Index.keys(t => [{ column: t.code }, { column: archived.store }])))
// @ts-expect-error included columns must belong to the index's table as well
base.pipe(index.pipe(Pg.Index.include(() => archived.store)))
const covering = index.pipe(Pg.Index.include(t => [t.store, t.amount]))
base.pipe(covering)
// @ts-expect-error an inline index also receives the current table
base.pipe(Index.make(t => t.code).pipe(Pg.Index.include(t => t.unknown)))
const reversed = index.pipe(Pg.Index.key(t => t.amount), Pg.Index.uniqueIndex)
Pg.Bulk.upsert(base.pipe(reversed), [row], { target: "amount" })
// @ts-expect-error the replaced key stays unavailable in either modifier order
Pg.Bulk.upsert(base.pipe(reversed), [row], { target: "code" })
const extended = index.pipe(Pg.Index.keys(t => [{ column: t.store }]), Pg.Index.include(t => t.code), Pg.Index.uniqueIndex)
Query.upsert(base.pipe(extended), row, "store")

const larger = Table.make("inventory", { ...base[Table.TypeId].fields, missing: Column.int() })
// @ts-expect-error a matching name cannot add a field to the target
base.pipe(Unique.make(() => larger.missing))
// @ts-expect-error the field must exist on the receiving table
base.pipe(Index.make(() => larger.missing))
// @ts-expect-error a captured key must belong to the receiving table
base.pipe(PrimaryKey.make(() => larger.missing))
// @ts-expect-error a replacement key cannot extend the receiving table
base.pipe(index.pipe(Pg.Index.key(() => larger.missing)))
// @ts-expect-error an included field must exist on the receiving table
base.pipe(index.pipe(Pg.Index.include(() => larger.missing)))
const sameName = base.pipe(Unique.make(() => larger.code))
Query.upsert(sameName, row, "code")
// @ts-expect-error the original table shape survives a captured selector
sameName.missing
const repeated = base.pipe(index.pipe(
  Pg.Index.uniqueIndex, Pg.Index.keys(t => [{ column: t.amount }, { column: t.amount, order: "desc" }])
))
Query.upsert(repeated, row, "amount")
Pg.Bulk.upsert(repeated, [row], { target: "amount" })
// @ts-expect-error a repeated index key still names only one conflict column
Query.upsert(repeated, row, ["amount", "amount"])
// @ts-expect-error duplicate targets are not accepted by bulk writes either
Pg.Bulk.upsert(repeated, [row], { target: ["amount", "amount"] })

const namedSource = Table.make("inventory", { name: Column.text() })
// @ts-expect-error Table.name is metadata, not a field of the receiving table
base.pipe(Unique.make(() => namedSource.name))
// @ts-expect-error indexes must validate field names rather than table properties
base.pipe(Index.make(() => namedSource.name))

class Book extends Table.Class<Book, "public", "book">("book")({
  id: Column.int().pipe(Column.primaryKey), name: Column.text(), length: Column.int()
}) {}
const book = { id: 1, name: "book", length: 7 }
Pg.Bulk.upsert(Book, [book], { target: "id", update: { name: Query.excluded(Book.columns.name) } })
Query.upsert(Book, book, "id", { length: Query.excluded(Book.columns.length) })
// @ts-expect-error the class constructor's name is not a SQL expression
Query.excluded(Book.name)
// @ts-expect-error the class constructor's arity is not a SQL expression
Query.excluded(Book.length)
// @ts-expect-error the SQL name column retains its text type
Query.upsert(Book, book, "id", { name: Query.excluded(Book.columns.length) })

const classFields = { id: Column.int().pipe(Column.primaryKey), value: Column.int() }
class First extends Table.Class<First>("first")(classFields) {}
class Second extends Table.Class<Second>("second")(classFields) {}
const classRow = { id: 1, value: 2 }
Query.insert(First, classRow).pipe(Query.returning({ value: First.value }))
// @ts-expect-error a class with a widened name cannot prove EXCLUDED ownership
Query.upsert(First, classRow, "id", { value: Query.excluded(Second.value) })
// @ts-expect-error bulk updates require the same proof
Pg.Bulk.upsert(First, [classRow], { target: "id", update: { value: Query.excluded(Second.value) } })
class Exact extends Table.Class<Exact, "public", "first">("first")(classFields) {}
Query.upsert(Exact, classRow, "id", { value: Query.excluded(Exact.value) })
// @ts-expect-error an identically shaped table with a different name is still foreign
Query.upsert(Exact, classRow, "id", { value: Query.excluded(Second.value) })

class Reports extends Table.Class<Reports, "reports", "entries">("entries", "reports")(classFields) {}
const reportSchema: "reports" = Reports[Table.TypeId].schemaName
// @ts-expect-error declaring a schema type must not silently target the default schema at runtime
class MissingSchema extends Table.Class<MissingSchema, "reports", "entries">("entries")(classFields) {}
// @ts-expect-error an explicit undefined cannot substitute for a required schema
class UndefinedSchema extends Table.Class<UndefinedSchema, "reports", "entries">("entries", undefined)(classFields) {}

const methodTable = Table.make("methods", {
  id: Column.int(), toString: Column.text().pipe(Column.default(Query.literal("fallback")))
})
const methodInsert = Query.insert(methodTable)
methodInsert.pipe(Query.from(Query.values([{ id: 1 }])))
methodInsert.pipe(Query.from(Query.unnest({ id: [1] }, "method_rows")))
methodInsert.pipe(Query.from(Query.select({ id: Query.literal(1) })))
Query.insert(methodTable, { id: 1 })
Pg.Bulk.insert(methodTable, [{ id: 1 }])
Pg.Bulk.insert(methodTable, [{ id: 1, toString: "actual" }])
// @ts-expect-error a supplied column named like an object method still requires text
methodInsert.pipe(Query.from(Query.values([{ id: 1, toString: 5 }])))

const requiredMethod = Table.make("required_method", { id: Column.int(), toString: Column.text() })
// @ts-expect-error an inherited method does not satisfy a required field
Query.insert(requiredMethod).pipe(Query.from(Query.values([{ id: 1 }])))
// @ts-expect-error an inherited method does not satisfy a required bulk field
Pg.Bulk.insert(requiredMethod, [{ id: 1 }])
// @ts-expect-error inherited names still reject a number when explicitly provided
Pg.Bulk.insert(methodTable, [{ id: 1, toString: 42 }])
// @ts-expect-error an explicitly supplied function cannot be bound as text
Pg.Bulk.insert(methodTable, [{ id: 1, toString: () => "wrong" }])

Pg.Executor.insertMany(methodTable, [{ id: 1 }])
declare const optionalMethod: { readonly toString?: typeof methodTable.toString }
// @ts-expect-error an optional projection can have no columns, even with a prototype name
Query.returning(optionalMethod)
// @ts-expect-error optional groups must still contain at least one definite column
Selection.optional(methodTable.id, optionalMethod)
// @ts-expect-error the only assignment could be omitted
Query.update(methodTable, optionalMethod)

const methodEntries = Table.make("method_entries", {
  id: Column.int().pipe(Column.primaryKey), toString: Column.text().pipe(Column.default(Query.literal("default"))),
  label: Column.text()
})
const omitted: Table.InsertOf<typeof methodEntries> = { id: 1, label: "a" }
const change: Table.UpdateOf<typeof methodEntries> = { label: "b" }
Stream.make({ id: 1, label: "a" }).pipe(Stream.run(Pg.Bulk.insertSink(methodEntries)))
// @ts-expect-error streams also check the type of a supplied SQL field
Stream.make({ id: 1, label: "a", toString: 5 }).pipe(Stream.run(Pg.Bulk.insertSink(methodEntries)))
Pg.Bulk.insert(methodEntries, [{ id: 1, label: "a" }, { id: 2, label: "b", toString: "value" }])
Pg.Executor.insertMany(methodEntries, [{ id: 1, label: "a" }, { id: 2, label: "b", toString: "value" }])
Pg.Bulk.upsert(methodEntries, [{ id: 1, label: "a" }, { id: 2, label: "b", toString: "value" }], {
  target: "id", update: { label: Query.excluded(methodEntries.label) }
})
Query.upsert(methodEntries, { id: 1, label: "a" }, "id", { label: Query.excluded(methodEntries.label) })
// @ts-expect-error a supplied function is not a text column, even under an inherited name
Stream.make({ id: 1, label: "a", toString: () => "wrong" }).pipe(Stream.run(Pg.Bulk.insertSink(methodEntries)))
Stream.make({ id: 1, label: "a", toString: "right" }).pipe(Stream.run(Pg.Bulk.insertSink(methodEntries)))
Stream.make(omitted).pipe(Stream.run(Pg.Bulk.insertSink(methodEntries)))
const writeEntries = Pg.Bulk.insertStream(methodEntries)
Stream.make(omitted).pipe(writeEntries)
Stream.make({ id: 1, label: "a", toString: "value" }).pipe(writeEntries)
// @ts-expect-error an optional Object method must not hide unrelated extra columns
Stream.make({ id: 1, label: "a", extra: "oops" }).pipe(writeEntries)
Pg.Bulk.insert(methodEntries, [omitted])
// @ts-expect-error the public insert payload rejects the explicit function too
const wrongPayload: Table.InsertOf<typeof methodEntries> = { id: 1, label: "a", toString: () => "not data" }
// @ts-expect-error the final row's extra key cannot hide in the union of all rows
Pg.Bulk.insert(methodEntries, [omitted, { id: 1, label: "a", extra: "oops" }])
