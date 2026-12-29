import * as Schema from "effect/Schema"
import { Aggregate, Column, Query, Scalar, Table } from "effect-qb"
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
