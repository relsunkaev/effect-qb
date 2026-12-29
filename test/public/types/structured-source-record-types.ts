import * as Effect from "effect/Effect"
import { Column, Query, Selection, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const books = Table.make("books", { id: Column.int(), name: Column.text() })

class Input {
  constructor(readonly id: number) {}
  get name() { return "inherited" }
}
interface Row { readonly id: number; readonly name: string }
const row: Row = new Input(1)
Query.insert(books).pipe(Query.from(Query.values([new Input(1)])))
Query.insert(books).pipe(Query.from(Query.values([row])))
const seed = Query.values([row, new Input(2)]).pipe(Query.as("seed"))
const selected = Query.select({ id: seed.id, name: seed.columns.name }).pipe(Query.from(seed))

class Columns {
  readonly id = [1, 2] as const
  get name() { return ["first", "second"] as const }
}
interface Arrays { readonly id: readonly [number, number]; readonly name: readonly [string, string] }
const arrays: Arrays = new Columns()
const items = Query.unnest(new Columns(), "items")
const names = Query.select({ name: items.columns.name }).pipe(Query.from(items))
Query.insert(books).pipe(Query.from(items))
Query.insert(books).pipe(Query.from(Query.unnest(arrays, "items")))

const validName: Query.ResultRow<typeof selected>["name"] = "inherited"
const validItem: Query.ResultRow<typeof names>["name"] = "second"
// @ts-expect-error UNNEST preserves the two declared literals.
const invalidItem: Query.ResultRow<typeof names>["name"] = "third"
// @ts-expect-error The class getter projects text.
const invalidName: Query.ResultRow<typeof selected>["name"] = 3
// @ts-expect-error The second row is missing a declared column.
Query.values([new Input(1), { id: 2 }])
// @ts-expect-error A column cannot refer to an outer table.
Query.values([{ id: books.id, name: "first" }])
// @ts-expect-error Array sources cannot refer to an outer table either.
Query.unnest({ id: [books.id] }, "dependent")

interface InvalidRow { readonly id: number; readonly name: object }
interface InvalidColumns { readonly id: readonly [number]; readonly name: readonly [object] }
interface UnevenColumns { readonly id: readonly [number]; readonly name: readonly [string, string] }
declare const invalidRow: InvalidRow
declare const invalidColumns: InvalidColumns
declare const uneven: UnevenColumns
// @ts-expect-error Plain objects are not SQL expressions.
Query.values([invalidRow])
// @ts-expect-error Array elements must also be SQL inputs.
Query.unnest(invalidColumns, "invalid")
// @ts-expect-error Every declared column must have the same length.
Query.unnest(uneven, "uneven")

class ResultFields {
  readonly id = books.id
  get name() { return books.name }
}
const fields = new ResultFields()
const returned = Query.insert(books, { id: 1, name: "one" }).pipe(Query.returning(fields))
const written = Pg.Bulk.insert(books, [row], { returning: fields })
declare const dbRow: Query.ResultRow<typeof returned>
declare const bulkRow: Effect.Success<typeof written>[number]
dbRow.name.toUpperCase()
bulkRow.id.toFixed()
// @ts-expect-error inherited returned fields retain their SQL types
dbRow.name.toFixed()
// @ts-expect-error class projections still check target ownership
Pg.Bulk.insert(Table.make("archive", { id: Column.int(), name: Column.text() }), [row], { returning: fields })
// @ts-expect-error an inherited application string is not a SQL expression
Query.returning(new Input(1))

const totals = Table.make("totals", {
  id: Column.int().pipe(Column.primaryKey),
  amount: Column.int(),
  calculated: Column.int().pipe(Column.generated(Query.literal(1)))
})
const initial = { id: 1, amount: 8 }
class Adjustment { get amount() { return 10 } }
class GeneratedAdjustment extends Adjustment { get calculated() { return 20 } }
interface NamedAdjustment { readonly amount: number; readonly calculated: number }
const named: NamedAdjustment = new GeneratedAdjustment()
Pg.Bulk.upsert(totals, [initial], { target: "id", update: new Adjustment() })
Query.upsert(totals, initial, "id", new Adjustment())
Query.insert(totals, initial).pipe(Query.onConflict("id", { update: new Adjustment() }))
// @ts-expect-error a generated getter is still a generated column assignment
Pg.Bulk.upsert(totals, [initial], { target: "id", update: new GeneratedAdjustment() })
// @ts-expect-error a named interface must meet the same restriction
Pg.Bulk.upsert(totals, [initial], { target: "id", update: named })
// @ts-expect-error ordinary upserts reject generated fields in classes too
Query.upsert(totals, initial, "id", new GeneratedAdjustment())
// @ts-expect-error applying a conflict action validates every declared field
Query.insert(totals, initial).pipe(Query.onConflict("id", { update: named }))
// @ts-expect-error the incoming record also cannot assign a generated column
Query.upsert(totals, new class extends GeneratedAdjustment { readonly id = 1 }(), "id")
// @ts-expect-error an unknown getter cannot silently become an assignment
Query.upsert(totals, initial, "id", new class extends Adjustment { get extra() { return 1 } }())
// @ts-expect-error the expression in a getter still belongs to another table
Pg.Bulk.upsert(totals, [initial], { target: "id", update: new class { get amount() { return books.id } }() })

const hidden = Object.defineProperty({ name: books.name }, "name", { enumerable: false })
const optional = Selection.optional(books.id)(hidden)
const withOptional = Pg.Bulk.insert(books, [row], { returning: { optional } })
declare const projected: Effect.Success<typeof withOptional>[number]
projected.optional.name.toUpperCase()
// @ts-expect-error non-enumerable selected fields retain their SQL type
projected.optional.name.toFixed()
