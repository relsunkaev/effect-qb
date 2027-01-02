import * as Schema from "effect/Schema"
import { Column, Json, Projection, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const parents = Table.make("parents", { id: Column.int() })
const children = Table.make("children", {
  id: Column.int(),
  payload: Column.json(Schema.Struct({ amount: Schema.NumberFromString }).pipe(
    Schema.encodeKeys({ amount: "stored_amount" })
  ))
})
const read = Query.select({
  parent: Query.as(parents.id, "entry"),
  child: { id: children.id, payload: children.payload, stored: children.payload.stored_amount },
  missing: Query.isNull(children.id)
}).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(parents.id, children.id)))
const compiled = Projection.compile(read)
const applicationRow = Query.resultSchema(read)
const rendered = Pg.Renderer.make().render(read)

type Decoded = typeof applicationRow.Type
type Expected = {
  readonly parent: number
  readonly child: {
    readonly id: number | null
    readonly payload: { readonly amount: number } | null
    readonly stored: string | null
  }
  readonly missing: boolean
}
type ResultShape = Expect<Equal<Decoded, Expected>>
type MatchesQuery = Expect<Equal<Decoded, Query.ResultRow<typeof read>>>
type DecodedEncoding = Expect<Equal<typeof applicationRow.Encoded, Decoded>>
type SingleResult = Expect<Equal<ReturnType<typeof compiled.decode>, Decoded>>
type BatchResult = Expect<Equal<ReturnType<typeof compiled.decodeRows>, readonly Decoded[]>>
const decoded = compiled.decode(rendered, {})
const validated: Decoded = Schema.decodeUnknownSync(applicationRow)(decoded)
// @ts-expect-error runtime null-extension is reflected in the result
const guaranteed: number = validated.child.id
// @ts-expect-error stored fields are encoded strings
const amount: number | null = validated.child.stored
// @ts-expect-error an alias changes the SQL name, not the application key
validated.entry
// @ts-expect-error whole-column results expose decoded keys
validated.child.payload?.stored_amount

const present = read.pipe(Query.where(Query.isNotNull(children.id)))
const presentSchema = Query.resultSchema(present)
type Present = Expect<Equal<typeof presentSchema.Type["child"]["id"], number>>
const absent = read.pipe(Query.where(Query.isNull(children.id)))
const absentSchema = Query.resultSchema(absent)
type Absent = Expect<Equal<typeof absentSchema.Type["child"]["id"], null>>

const titles = Table.make("titles", { id: Column.int(), title: Column.text().pipe(Column.nullable) })
const labels = Query.select({
  title: Query.case().when(Query.isNotNull(titles.title), Pg.Function.upper(titles.title)).else("missing"),
  child: Query.case().when(Query.eq(parents.id, 1), titles.id).else(parents.id)
}).pipe(Query.from(parents), Query.leftJoin(titles, Query.eq(parents.id, titles.id)))
const labelsSchema = Query.resultSchema(labels)
type NonNullLabel = Expect<Equal<typeof labelsSchema.Type["title"], string>>
type NullableChild = Expect<Equal<typeof labelsSchema.Type["child"], number | null>>

const base = Query.select({ parent: parents.id, child: { id: children.id, payload: children.payload } }).pipe(
  Query.from(parents), Query.leftJoin(children, Query.eq(parents.id, children.id))
)
const nested = base.pipe(Query.with("nested"))
const projected = Query.select({
  id: nested.child.id,
  stored: nested.child.payload.stored_amount
}).pipe(Query.from(nested))
const reboundSchema = Query.resultSchema(projected)
type Rebound = Expect<Equal<typeof reboundSchema.Type, { readonly id: number | null; readonly stored: string | null }>>
// @ts-expect-error paths on a CTE still use encoded schema keys
nested.child.payload.amount
const filtered = Query.as(base.pipe(Query.where(Query.isNotNull(children.id))), "filtered")
const selected = Query.select({ id: filtered.child.id }).pipe(Query.from(filtered))
type Filtered = Expect<Equal<Query.ResultRow<typeof selected>, { readonly id: number }>>
// @ts-expect-error another rendered layout cannot be decoded as this projection
compiled.decode(Pg.Renderer.make().render(selected), {})

const events = Table.make("events", {
  payload: Column.json(Schema.Union([
    Schema.Struct({ kind: Schema.Literal("created"), id: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("deleted"), reason: Schema.String })
  ])).pipe(Column.exactStringEquality)
})
const kind = events.payload.kind.pipe(Json.text)
const byStoredAmount = Query.select({ data: children.payload }).pipe(
  Query.from(children), Query.where(Query.eq(children.payload.stored_amount.pipe(Json.text), "0042"))
)
type DecodedAmount = Expect<Equal<Query.ResultRow<typeof byStoredAmount>["data"], { readonly amount: number }>>
const twoShapes = Table.make("two_shapes", {
  data: Column.json(Schema.Struct({ amount: Schema.NumberFromString, kind: Schema.String })).pipe(Column.exactStringEquality)
})
const byAmount = Query.select({ data: twoShapes.data }).pipe(
  Query.from(twoShapes),
  Query.where(Query.eq(twoShapes.data.amount.pipe(Json.text), "0042")),
  Query.where(Query.eq(twoShapes.data.kind.pipe(Json.text), "paid"))
)
type Amount = Expect<Equal<Query.ResultRow<typeof byAmount>["data"]["amount"], number>>
type Kind = Expect<Equal<Query.ResultRow<typeof byAmount>["data"]["kind"], "paid">>
const created = Query.select({ event: events.payload, kind }).pipe(Query.from(events), Query.where(Query.eq(kind, "created")))
const createdSchema = Query.resultSchema(created)
type Created = typeof createdSchema.Type
type SelectedKind = Expect<Equal<Created["kind"], "created">>
type PayloadKind = Expect<Equal<Created["event"]["kind"], "created">>
type PayloadId = Expect<Equal<Created["event"]["id"], string>>
// @ts-expect-error the excluded variant cannot appear in this result
type MissingReason = Created["event"]["reason"]
const update = Query.update(children, { payload: { amount: 1 } })
const returning = update.pipe(Query.returning({ payload: children.payload }))
const result = Query.resultSchema(returning)
type Returning = Expect<Equal<typeof result.Type, { readonly payload: { readonly amount: number } }>>

const seed = Query.values([{ id: 1, name: "Alice", rows: "row", kind: "person", columns: "value" }] as const)
  .pipe(Query.as("seed"))
type ValuesName = Expect<Equal<typeof seed.name, "seed">>
type ValuesKind = Expect<Equal<typeof seed.kind, "values">>
const people = Query.select({
  id: seed.id,
  name: seed.columns.name,
  kind: seed.columns.kind,
  rows: seed.columns.rows,
  columns: seed.columns.columns
}).pipe(Query.from(seed))
const cte = people.pipe(Query.with("people"))
const derived = Query.as(people, "derived")
const lateral = people.pipe(Query.lateral("lateral"))
type CteName = Expect<Equal<typeof cte.name, "people">>
type CteKind = Expect<Equal<typeof cte.kind, "cte">>
type DerivedName = Expect<Equal<typeof derived.name, "derived">>
type LateralName = Expect<Equal<typeof lateral.name, "lateral">>
const named = Query.select({ id: cte.id, name: cte.columns.name, value: cte.columns.columns }).pipe(Query.from(cte))
type Named = Expect<Equal<Query.ResultRow<typeof named>, { readonly id: 1; readonly name: "Alice"; readonly value: "value" }>>
// @ts-expect-error metadata is not an expression
Query.select({ name: cte.name })
const arrays = Query.unnest({ name: ["Ada"], arrays: [123], columns: ["field"] } as const, "array_rows")
type ArrayName = Expect<Equal<typeof arrays.name, "array_rows">>
const arrayQuery = Query.select({ name: arrays.columns.name, val: arrays.columns.arrays }).pipe(Query.from(arrays))
type ArrayResult = Expect<Equal<Query.ResultRow<typeof arrayQuery>, { readonly name: "Ada"; readonly val: 123 }>>

const set = Query.unionAll(read, read)
type SetRow = Expect<Equal<Query.ResultRow<typeof set>, Decoded>>
const first = Query.select({ id: parents.id }).pipe(Query.from(parents), Query.where(Query.eq(parents.id, 1)))
const second = Query.select({ id: parents.id }).pipe(Query.from(parents), Query.where(Query.eq(parents.id, 2)))
const union = Query.unionAll(first, second)
const unionSource = Query.as(union, "union_source")
const limited = Query.select({ id: unionSource.id }).pipe(Query.from(unionSource), Query.limit(1))
const difference = Query.except(first, second)
type SetIds = Expect<Equal<Query.ResultRow<typeof union>["id"], 1 | 2>>
type LimitedSetIds = Expect<Equal<Query.ResultRow<typeof limited>["id"], 1 | 2>>
type DifferenceIds = Expect<Equal<Query.ResultRow<typeof difference>["id"], 1>>

const constructed = Query.select({
  data: Json.buildObject({
    parent: parents.id,
    child: children.id,
    stored: children.payload,
    pair: Json.buildArray(parents.id, children.id)
  })
}).pipe(Query.from(parents), Query.leftJoin(children, Query.eq(parents.id, children.id)))
type Constructed = Query.ResultRow<typeof constructed>["data"]
type ConstructedParent = Expect<Equal<Constructed["parent"], number>>
type ConstructedChild = Expect<Equal<Constructed["child"], number | null>>
type ConstructedPair = Expect<Equal<Constructed["pair"], readonly [number, number | null]>>
type ConstructedStored = Expect<Equal<Constructed["stored"], { readonly stored_amount: string } | null>>
// @ts-expect-error the JSON object itself survives an unmatched outer join
const missingContainer: Constructed = null
const narrowed = constructed.pipe(Query.where(Query.isNotNull(children.id)))
type NarrowedChild = Expect<Equal<Query.ResultRow<typeof narrowed>["data"]["child"], number>>
