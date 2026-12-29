import * as Schema from "effect/Schema"
import { Aggregate, Column, Json, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const parents = Table.make("parents", { id: Column.int() })
const children = Table.make("children", {
  id: Column.int(),
  value: Pg.Column.jsonb(Schema.NullOr(Schema.String)),
  both: Pg.Column.jsonb(Schema.NullOr(Schema.String)).pipe(Column.nullable),
  optional: Pg.Column.jsonb(Schema.String).pipe(Column.nullable),
  encoded: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
})

const fallback = Pg.Jsonb.buildArray()
const stored = Query.coalesce(children.value, fallback)
const values = Query.select({
  json: Pg.Function.jsonAgg(stored),
  jsonb: Pg.Function.jsonbAgg(stored),
  native: Pg.Function.arrayAgg(stored),
  both: Pg.Function.jsonbAgg(Query.coalesce(children.both, fallback)),
  optional: Pg.Function.jsonbAgg(Query.coalesce(children.optional, fallback))
}).pipe(Query.from(children))
type Values = Query.ResultRow<typeof values>
type KeepsStoredNull = Expect<Equal<null extends Scalar.RuntimeOf<typeof stored> ? true : false, true>>
type KeepsBoth = Expect<Equal<null extends NonNullable<Values["both"]>[number] ? true : false, true>>
type RemovesSqlNull = Expect<Equal<null extends NonNullable<Values["optional"]>[number] ? true : false, false>>
declare const result: Values
// @ts-expect-error COALESCE replaces SQL NULL, but never a JSON null document
result.jsonb?.map(x => x.length)
// @ts-expect-error JSON and JSONB aggregates have the same null semantics
result.json?.map(x => x.length)
// @ts-expect-error native arrays retain JSON null elements too
result.native?.map(x => x.length)
result.optional?.map(x => x.length)

const narrowed = Query.select({ both: children.both })
  .pipe(Query.from(children), Query.where(Query.isNotNull(children.both)))
type IsNotNullKeepsJsonNull = Expect<Equal<Query.ResultRow<typeof narrowed>["both"], string | null>>
const nestedFallback = Query.select({ value: Query.coalesce(Query.coalesce(children.both, null), fallback) })
  .pipe(Query.from(children))
type NestedNull = Expect<Equal<null extends Query.ResultRow<typeof nestedFallback>["value"] ? true : false, true>>

const item = Pg.Jsonb.buildObject({ id: children.id, document: children.encoded })
const array = Pg.Function.jsonbAgg(item).pipe(Aggregate.orderBy(parents.id))
const object = Pg.Function.jsonObjectAgg(parents.id, item)
const items = Pg.Jsonb.get(Pg.Jsonb.buildObject({ items: array }), Pg.Jsonb.key("items"))
const branch = Query.case().when(Query.eq(parents.id, 1), item).else(item)
const root = Query.case().when(Query.eq(Query.count(parents.id), 1), array).else(array)
const field = Query.coalesce(Pg.Jsonb.get(item, Pg.Jsonb.key("id")), fallback)
const joined = Query.select({
  first: array[0]!,
  nested: items[0]!,
  explicit: Pg.Jsonb.get(items, Pg.Jsonb.index(0)),
  branch: Pg.Function.jsonbAgg(branch)[0]!,
  root: Pg.Jsonb.get(root, Pg.Jsonb.index(0)),
  merged: Pg.Function.jsonbAgg(Pg.Jsonb.merge(item, {}))[0]!,
  native: Pg.Function.arrayAgg(Query.coalesce(field, fallback)),
  stored: Pg.Function.jsonbAgg(field),
  byId: object["1"]!
}).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)))
type Row = Query.ResultRow<typeof joined>
type Item = { readonly id: number | null; readonly document: { readonly count: string } | null }
type First = Expect<Equal<Row["first"], Item | null>>
type Nested = Expect<Equal<Row["nested"], Item | null>>
type Explicit = Expect<Equal<Row["explicit"], Item | null>>
type ById = Expect<Equal<Row["byId"], Item | null>>
type Branch = Expect<Equal<Row["branch"], Item | null>>
type Root = Expect<Equal<Row["root"], Item | null>>
type Merged = Expect<Equal<Row["merged"], Item | null>>
type ProjectedFields = readonly (number | readonly [] | null)[] | null
type Native = Expect<Equal<Row["native"], ProjectedFields>>
type Stored = Expect<Equal<Row["stored"], ProjectedFields>>
declare const row: Row
// @ts-expect-error the JSON object can exist with an absent joined field
row.first?.id.toFixed()
// @ts-expect-error field access still addresses stored JSON
row.byId?.document?.count.toFixed()
// @ts-expect-error SQL COALESCE keeps the null inside a constructed JSON field
row.stored?.map(x => x.toString())
// @ts-expect-error native arrays retain that same encoded null
row.native?.map(x => x.toString())
const matched = joined.pipe(Query.where(Query.isNotNull(children.id)))
type Match = Expect<Equal<NonNullable<Query.ResultRow<typeof matched>["first"]>["id"], number>>

const first = Query.firstValue(Pg.Jsonb.buildObject({ child: item }), { orderBy: [{ value: parents.id }] })
const windowed = Query.select({ child: Pg.Jsonb.get(first, Pg.Jsonb.key("child")) })
  .pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)))
type Window = Expect<Equal<NonNullable<Query.ResultRow<typeof windowed>["child"]>, Item>>

const converted = Pg.Jsonb.toJsonb(Pg.Function.jsonAgg(item))
const arrays = Query.select({
  converted, element: converted[1]!,
  reversed: Json.toJson(array)[1]!,
  native: Pg.Jsonb.toJsonb(Pg.Function.arrayAgg(item)),
  roundTrip: Json.toJson(converted)[1]!
}).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)))
type Arrays = Query.ResultRow<typeof arrays>
type Converted = Expect<Equal<Arrays["converted"], readonly Item[] | null>>
type ConvertedPath = Expect<Equal<Arrays["element"], Item | null>>
type ReversedPath = Expect<Equal<Arrays["reversed"], Item | null>>
type ConvertedNative = Expect<Equal<Arrays["native"], readonly Item[] | null>>
type RoundTrip = Expect<Equal<Arrays["roundTrip"], Item | null>>
declare const wrapped: Arrays
// @ts-expect-error converting a JSON aggregate retains unmatched fields
wrapped.element?.id.toFixed()
// @ts-expect-error converting a native array retains unmatched fields
wrapped.native?.[1]?.id.toFixed()
const matchedArrays = arrays.pipe(Query.where(Query.isNotNull(children.id)))
type MatchedArray = Expect<Equal<NonNullable<Query.ResultRow<typeof matchedArrays>["element"]>["id"], number>>

const spec = { orderBy: [{ value: parents.id }] } as const
const offsets = Query.select({
  lag: Query.lag(item, { spec }),
  lead: Json.toJson(Query.lead(item, { spec })),
  nested: Pg.Jsonb.buildObject({ last: Query.lastValue(item, spec) })
}).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)))
type Offsets = Query.ResultRow<typeof offsets>
type Previous = Expect<Equal<Offsets["lag"], Item | null>>
type Next = Expect<Equal<Offsets["lead"], Item | null>>
type NestedLast = Expect<Equal<Offsets["nested"]["last"], Item>>
declare const previous: Offsets
// @ts-expect-error a previous row can exist but have no matching child
previous.lag?.id.toFixed()

const editable = Pg.Jsonb.buildObject({ id: children.id, document: children.encoded, parent: parents.id })
const edits = Query.select({
  set: Pg.Function.jsonbAgg(Pg.Jsonb.set(editable, Pg.Jsonb.key("parent"), 44)),
  inserted: Pg.Function.jsonbAgg(Pg.Jsonb.insert(editable, Pg.Jsonb.key("child"), item)),
  deleted: Pg.Function.jsonbAgg(Pg.Jsonb.delete(editable, Pg.Jsonb.key("parent"))),
  removed: Pg.Function.jsonbAgg(Pg.Jsonb.remove(editable, Pg.Jsonb.key("parent"))),
  stripped: Pg.Function.jsonbAgg(Pg.Jsonb.stripNulls(editable))
}).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)))
type Edits = Query.ResultRow<typeof edits>
type ElementOf<K extends keyof Edits> = NonNullable<NonNullable<Edits[K]>[number]>
type EditedId = Expect<Equal<ElementOf<"set">["id"], number | null>>
type InsertedId = Expect<Equal<ElementOf<"inserted">["child"]["id"], number | null>>
type DeletedId = Expect<Equal<ElementOf<"deleted">["id"], number | null>>
type RemovedId = Expect<Equal<ElementOf<"removed">["id"], number | null>>
type StrippedId = Expect<Equal<ElementOf<"stripped">["id"], number | undefined>>
declare const changed: Edits
// @ts-expect-error editing another field preserves an unmatched child's JSON null
changed.set?.map(x => x?.id.toFixed())
// @ts-expect-error delete preserves the remaining nullable fields
changed.deleted?.map(x => x?.id.toFixed())
// @ts-expect-error stripNulls removes the field on unmatched rows
changed.stripped?.map(x => x?.id.toFixed())
// @ts-expect-error removed fields are absent
changed.removed?.map(x => x?.parent)

const group = Query.select({ docs: Pg.Function.arrayAgg(children.encoded) })
  .pipe(Query.from(parents), Query.leftJoin(children, Query.eq(children.id, parents.id)), Query.with("grouped"))
const report = Query.select({ direct: group.docs, stored: Pg.Jsonb.buildObject({ docs: group.docs }) }).pipe(Query.from(group))
type Report = Query.ResultRow<typeof report>
type Direct = Expect<Equal<Report["direct"], readonly ({ readonly count: number } | null)[] | null>>
type StoredDocuments = Expect<Equal<Report["stored"]["docs"], readonly ({ readonly count: string } | null)[] | null>>
declare const reportRow: Report
reportRow.direct?.map(x => x?.count.toFixed())
// @ts-expect-error JSON wrapping still addresses encoded elements after a CTE
reportRow.stored.docs?.map(x => x?.count.toFixed())

const methodDocs = Table.make("method_docs", {
  body: Pg.Column.jsonb(Schema.Struct({ toString: Schema.optionalKey(Schema.String) }))
})
const optionalMethod = Query.select({ field: methodDocs.body.pipe(Json.key("toString")) }).pipe(Query.from(methodDocs))
type OptionalMethod = Expect<Equal<Query.ResultRow<typeof optionalMethod>["field"], string | null>>
