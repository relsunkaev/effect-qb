import * as Schema from "effect/Schema"
import { Cast, Column, Projection, Query, Scalar, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import * as My from "effect-qb/mysql"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const authors = Table.make("authors", { id: Column.int(), name: Column.text() })
const books = Table.make("books", {
  id: Column.int(), author: Column.int(), title: Column.varchar(40), subtitle: Column.text().pipe(Column.nullable),
  details: Pg.Column.jsonb(Schema.Struct({ price: Schema.NumberFromString }).pipe(Schema.encodeKeys({ price: "amount" }))),
  tags: Column.int().pipe(Pg.Column.array())
})
const ids = Pg.Function.arrayAgg(books.id)
const stored = Pg.Function.jsonbAgg(books.details)
const report = Query.select({
  ids, details: Pg.Function.arrayAgg(books.details), stored,
  subtitles: Pg.Function.jsonAgg(books.subtitle),
  titles: Pg.Function.stringAgg(books.title, ", "),
  byName: Pg.Function.jsonObjectAgg(books.title, books.details),
  byId: Pg.Function.jsonbObjectAgg(books.id, books.subtitle),
  empty: Query.coalesce(ids, Cast.to("{}", Pg.Type.array(Type.int())))
}).pipe(Query.from(books))
type Row = Query.ResultRow<typeof report>
type Result = Expect<Equal<Omit<Row, "empty">, {
  readonly ids: readonly number[] | null
  readonly details: readonly { readonly price: number }[] | null
  readonly stored: readonly { readonly amount: string }[] | null
  readonly subtitles: readonly (string | null)[] | null
  readonly titles: string | null
  readonly byName: Readonly<Record<string, { readonly amount: string }>> | null
  readonly byId: Readonly<Record<string, string | null>> | null
}>>
type Empty = Expect<Equal<Row["empty"][number], number>>
type Kind = Expect<Equal<Scalar.KindOf<typeof stored>, "aggregate">>
type Source = Expect<Equal<Scalar.DependenciesOf<typeof ids>, "books">>
const projected = Projection.compile(report)
type Compiled = Expect<Equal<typeof projected.schema.Type, Row>>
Pg.Renderer.make().render(report)

const joined = Query.select({
  ids, stored, nested: Pg.Function.jsonbAgg(Pg.Jsonb.buildObject({ title: books.title, id: authors.id })),
  byName: Pg.Function.jsonbObjectAgg(authors.name, books.id)
}).pipe(Query.from(authors), Query.leftJoin(books, Query.eq(books.author, authors.id)))
type Join = Expect<Equal<Query.ResultRow<typeof joined>, {
  readonly ids: readonly (number | null)[] | null
  readonly stored: readonly ({ readonly amount: string } | null)[] | null
  readonly nested: readonly { readonly title: string | null; readonly id: number }[] | null
  readonly byName: Readonly<Record<string, number | null>> | null
}>>
const narrowed = joined.pipe(Query.where(Query.isNotNull(books.id)))
type Narrowed = Expect<Equal<Query.ResultRow<typeof narrowed>["ids"], readonly number[] | null>>
Pg.Renderer.make().render(joined)

const fallbacks = Query.select({
  native: Query.coalesce(ids, Cast.to("{}", Pg.Type.array(Type.int()))),
  json: Query.coalesce(Pg.Function.jsonbAgg(books.title), Pg.Jsonb.buildArray())
}).pipe(Query.from(authors), Query.leftJoin(books, Query.eq(books.author, authors.id)))
type Fallbacks = Query.ResultRow<typeof fallbacks>
type NativeItem = Expect<Equal<Fallbacks["native"][number], number | null>>
type JsonItem = Expect<Equal<Fallbacks["json"][number], string | null>>
const windowIds = Query.over(ids, { partitionBy: [authors.id] })
const windowWrapper = Pg.Jsonb.buildObject({ arr: windowIds })
const windowed = Query.select({
  ids: windowIds, windowWrapper,
  fallback: Query.coalesce(windowIds, Cast.to("{}", Pg.Type.array(Type.int())))
}).pipe(Query.from(authors), Query.leftJoin(books, Query.eq(books.author, authors.id)))
type WindowIds = Expect<Equal<Query.ResultRow<typeof windowed>["ids"], readonly (number | null)[] | null>>
type WindowFallback = Expect<Equal<Query.ResultRow<typeof windowed>["fallback"][number], number | null>>
type WindowKind = Expect<Equal<Scalar.KindOf<typeof windowWrapper>, "window">>
type WindowJson = Expect<Equal<Query.ResultRow<typeof windowed>["windowWrapper"]["arr"], readonly (number | null)[] | null>>

const wrapped = Pg.Jsonb.buildObject({ arr: Pg.Function.jsonbAgg(books.id), details: Pg.Function.arrayAgg(books.details) })
const wrappers = Query.select({
  ids, wrapped,
  tuple: Pg.Jsonb.buildArray(Query.coalesce(stored, Pg.Jsonb.buildArray()))
}).pipe(Query.from(authors), Query.leftJoin(books, Query.eq(books.author, authors.id)))
Pg.Renderer.make().render(wrappers)
type Wrappers = Query.ResultRow<typeof wrappers>
type WrapperKind = Expect<Equal<Scalar.KindOf<typeof wrapped>, "aggregate">>
type WrappedAgg = Expect<Equal<Wrappers["wrapped"]["arr"], readonly (number | null)[] | null>>
type WrappedDetails = Expect<Equal<Wrappers["wrapped"]["details"], readonly ({ readonly amount: string } | null)[] | null>>
type CoalescedJson = Expect<Equal<Wrappers["tuple"][0][number], { readonly amount: string } | null>>
// @ts-expect-error a JSON builder cannot hide ungrouped columns among aggregate fields
Pg.Renderer.make().render(Query.select({ mixed: Pg.Jsonb.buildObject({ ids, title: books.title }) }).pipe(Query.from(books)))
// @ts-expect-error a JSON array builder carries its aggregate kind into outer expressions
Pg.Function.jsonAgg(Pg.Jsonb.buildArray(ids))

// @ts-expect-error a JSON aggregate exposes stored keys
stored[0]!.price
// @ts-expect-error array elements retain the decoded price type
const wrong: Row["details"] = [{ price: "42" }]
// @ts-expect-error a PostgreSQL aggregate is not portable
Sq.Renderer.make().render(Query.select({ ids }).pipe(Query.from(books)))
// @ts-expect-error a PostgreSQL aggregate cannot read a MySQL expression
Pg.Function.arrayAgg(Query.column("title", My.Type.tinytext()))
// @ts-expect-error the key's source must be present
Pg.Renderer.make().render(Query.select({ names: Pg.Function.jsonObjectAgg(authors.name, books.id) }).pipe(Query.from(books)))
// @ts-expect-error the delimiter's source must be present
Pg.Renderer.make().render(Query.select({ titles: Pg.Function.stringAgg(books.title, authors.name) }).pipe(Query.from(books)))
// @ts-expect-error aggregate selections cannot be mixed with ungrouped scalar columns
Pg.Renderer.make().render(Query.select({ ids, title: books.title }).pipe(Query.from(books)))
// @ts-expect-error array inputs require PostgreSQL's distinct multidimensional overload
Pg.Function.arrayAgg(books.tags)
// @ts-expect-error nullable object keys are invalid
Pg.Function.jsonObjectAgg(books.subtitle, books.id)
// @ts-expect-error JSON object keys cannot be JSON documents
Pg.Function.jsonbObjectAgg(books.details, books.id)
// @ts-expect-error delimiter requires text
Pg.Function.stringAgg(books.title, books.id)
// @ts-expect-error text concatenation does not coerce integer expressions
Pg.Function.stringAgg(books.id, ",")
// @ts-expect-error aggregate inputs must be scalar
Pg.Function.arrayAgg(Query.count(books.id))
// @ts-expect-error window expressions cannot be nested in aggregate calls
Pg.Function.jsonAgg(Query.rowNumber({ orderBy: [{ value: books.id }] }))
