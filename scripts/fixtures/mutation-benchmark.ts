import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

const payload = Schema.Struct({
  count: Schema.NumberFromString,
  labels: Schema.Array(Schema.String)
})
const items = Table.make("items", {
  id: Column.int().pipe(Column.primaryKey),
  sku: Column.text().pipe(Column.unique),
  label: Column.text().pipe(Column.nullable),
  active: Column.boolean().pipe(Column.default(Query.literal(true))),
  payload: Pg.Column.jsonb(payload),
  computed: Column.int().pipe(Column.generated(Query.literal(5)))
})

const input = {
  id: 1, sku: "sample", label: null, payload: { count: 42, labels: ["new"] }
} satisfies Table.InsertOf<typeof items>
const changes = {
  label: Query.excluded(items.label),
  active: true,
  payload: Query.excluded(items.payload)
}
const upsert = Query.insert(items, input).pipe(
  Query.onConflict("sku", { update: changes }),
  Query.returning({ id: items.id, payload: items.payload, label: items.label })
)
Pg.Compiler.compile(upsert)
declare const row: Query.ResultRow<typeof upsert>
const decoded: number = row.payload.count
// @ts-expect-error a conflicting row may have no label
const label: string = row.label

const incoming = Table.make("incoming", {
  id: Column.int(), sku: Column.text(), label: Column.text(), payload: Pg.Column.jsonb(payload)
})
const merge = Query.merge(items, incoming, Query.eq(items.id, incoming.id), {
  whenMatched: { update: { label: incoming.label, payload: incoming.payload } },
  whenNotMatched: { values: { id: incoming.id, sku: incoming.sku, payload: incoming.payload } }
})
Pg.Compiler.compile(merge)
// @ts-expect-error the target computes this column
Query.insert(items, input).pipe(Query.onConflict("sku", { update: { ...changes, computed: 0 } }))
// @ts-expect-error insert values must be decoded
Query.upsert(items, { ...input, payload: { count: "42", labels: [] } }, "sku", changes)
