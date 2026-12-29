import * as Schema from "effect/Schema"
import { Aggregate, Column, Json, Query, Scalar, Selection, Table } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const ids = Table.make("ids", { id: Column.int() })
const docs = Table.make("docs", {
  id: Column.int(),
  data: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }).pipe(Schema.encodeKeys({ count: "price" })))
})
const native = Pg.Function.arrayAgg(docs.data)
const jsonb = Pg.Jsonb.toJsonb(native)
const joined = Query.select({ native, json: Json.toJson(native), jsonb, first: jsonb[0]! }).pipe(
  Query.from(ids), Query.leftJoin(docs, Query.eq(docs.id, ids.id))
)
type Stored = { readonly price: string }
type Decoded = { readonly count: number }
const match = Query.eq(docs.id, 1)
const maybeDoc = Query.case().when(match, docs.data).else(null)
const fallback = Query.coalesce(null, maybeDoc)
const maybeId = Query.case().when(match, null).else(docs.id)
const conditional = Query.select({
  native: Pg.Function.arrayAgg(maybeDoc),
  json: Pg.Function.jsonAgg(fallback),
  byId: Pg.Function.jsonbObjectAgg(docs.id, maybeDoc),
  ids: Pg.Function.arrayAgg(maybeId)
}).pipe(Query.from(docs))
type Conditional = Expect<Equal<Query.ResultRow<typeof conditional>, {
  readonly native: readonly (Decoded | null)[] | null
  readonly json: readonly (Stored | null)[] | null
  readonly byId: Readonly<Record<string, Stored | null>> | null
  readonly ids: readonly (number | null)[] | null
}>>
type ConditionalDb = Expect<Equal<Scalar.DbTypeOf<typeof maybeDoc>, Scalar.DbTypeOf<typeof docs.data>>>
type FallbackDb = Expect<Equal<Scalar.DbTypeOf<typeof fallback>, Scalar.DbTypeOf<typeof docs.data>>>
// @ts-expect-error a bare SQL NULL lacks a concrete array element type
Pg.Function.arrayAgg(Query.literal(null))
// @ts-expect-error all-null branches still lack a concrete input type
Pg.Function.jsonAgg(Query.case().when(match, null).else(null))
// @ts-expect-error SQL NULL within CASE still makes an object key nullable
Pg.Function.jsonbObjectAgg(maybeId, docs.data)
const maybeArray = Query.case().when(match, Query.column("ids", Pg.Type.array(Pg.Type.int4()))).else(null)
// @ts-expect-error possible array inputs still require PostgreSQL's multidimensional overload
Pg.Function.arrayAgg(maybeArray)
type Joined = Expect<Equal<Query.ResultRow<typeof joined>, {
  readonly native: readonly (Decoded | null)[] | null
  readonly json: readonly (Stored | null)[] | null
  readonly jsonb: readonly (Stored | null)[] | null
  readonly first: Stored | null
}>>

const spec = { orderBy: [{ value: docs.id }] } as const
const previous = Query.lag(native, { spec, default: [{ count: 4 }] })
const windowed = Query.select({
  previous, next: Query.lead(native, { spec, default: [] }), stored: Pg.Jsonb.toJsonb(previous)
}).pipe(Query.from(docs), Query.groupBy(docs.id))
type Windowed = Expect<Equal<Query.ResultRow<typeof windowed>, {
  readonly previous: readonly Decoded[] | null
  readonly next: readonly Decoded[] | null
  readonly stored: readonly Stored[] | null
}>>
// @ts-expect-error window defaults use the decoded type, including renamed keys
Query.lag(native, { spec, default: [{ price: "4" }] })
// @ts-expect-error a decoded count must be a number
Query.lead(native, { spec, default: [{ count: "4" }] })
const branch = Query.case().when(Query.eq(docs.id, 1), native).else(native)
// @ts-expect-error conditional arrays still require decoded defaults
Query.lag(branch, { spec, default: [{ price: "4" }] })
// @ts-expect-error combining arrays preserves the decoded element type
Query.lead(Query.coalesce(native, branch), { spec, default: [{ count: "4" }] })

const types = Pg.Schema.make("pg_temp")
const products = Table.make("qb_products", {
  stage: types.enum("qb_stage", ["queued", "active"]).column(),
  price: types.domain("qb_price", Column.number({ precision: 10, scale: 2 })).column().pipe(Column.nullable)
})
const typedArrays = Query.select({
  stages: Pg.Function.arrayAgg(products.stage),
  prices: Pg.Function.arrayAgg(products.price)
}).pipe(Query.from(products))
type TypedArrays = Expect<Equal<Query.ResultRow<typeof typedArrays>, {
  readonly stages: readonly ("queued" | "active")[] | null
  readonly prices: readonly (Scalar.DecimalString | null)[] | null
}>>

const ordered = { orderBy: [{ value: ids.id }] } as const
const present = Query.isNotNull(docs.id)
const lag = Query.lag(Pg.Jsonb.buildObject({ id: docs.id }), { spec: ordered })
const guarded = Query.select({
  previous: Query.case().when(present, lag).else(null),
  first: Query.case().when(present, Query.firstValue(docs.id, ordered)).else(-1),
  native: Query.case().when(present, Query.over(Pg.Function.arrayAgg(docs.id), ordered)).else(null),
  json: Query.case().when(present, Query.over(Pg.Function.jsonbAgg(docs.id), ordered)).else(null),
  nested: Query.case().when(present, Pg.Jsonb.buildObject({ current: docs.id, lag })).else(null),
  group: Selection.optional(docs.id, { current: docs.id, lag })
}).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)))
type Guarded = Query.ResultRow<typeof guarded>
type PreviousRow = { readonly id: number | null } | null
type GuardedRow = { readonly current: number; readonly lag: PreviousRow } | null
type GuardedWindow = Expect<Equal<Guarded, {
  readonly previous: PreviousRow
  readonly first: number | null
  readonly native: readonly (number | null)[] | null
  readonly json: readonly (number | null)[] | null
  readonly nested: GuardedRow
  readonly group: GuardedRow
}>>
declare const guardedRow: Guarded
// @ts-expect-error this row's guard says nothing about the previous row
guardedRow.previous?.id.toFixed()
// @ts-expect-error a native window includes unmatched rows
guardedRow.native?.map(id => id.toFixed())
// @ts-expect-error the JSON window includes those same rows
guardedRow.json?.map(id => id.toFixed())
const filtered = guarded.pipe(Query.where(present))
declare const filteredRow: Query.ResultRow<typeof filtered>
filteredRow.previous?.id.toFixed()
filteredRow.native?.map(id => id.toFixed())
filteredRow.json?.map(id => id.toFixed())

const defaults = Table.make("qb_window_defaults", { id: Column.int(), n: Column.int().pipe(Column.nullable) })
const known = Query.isNotNull(defaults.n)
const ordering = { orderBy: [{ value: defaults.id }] } as const
const decision = Query.case().when(known, "yes").else("no")
const decisions = Query.select({
  previous: Query.lag(decision, { spec: ordering, default: "no" }),
  next: Query.lead(decision, { spec: ordering })
}).pipe(Query.from(defaults), Query.where(known))
type Decisions = Expect<Equal<Query.ResultRow<typeof decisions>, {
  readonly previous: "yes" | "no" | null
  readonly next: "yes" | null
}>>
const numbers = Pg.Function.arrayAgg(defaults.n)
Query.lag<typeof numbers, typeof ordering>(numbers, { spec: ordering, default: [null] })
const previousNumbers = Query.lag(numbers, { spec: ordering, default: [null] })
const history = Query.select({
  previous: previousNumbers,
  next: Query.lead(numbers, { spec: ordering, default: [null] }),
  stored: Pg.Jsonb.toJsonb(previousNumbers),
  empty: Query.lead(numbers, { spec: ordering, default: [] })
}).pipe(Query.from(defaults), Query.where(known), Query.groupBy(defaults.id))
declare const samples: Query.ResultRow<typeof history>
// @ts-expect-error the previous row default can contain null despite WHERE
samples.previous?.map(n => n.toFixed())
// @ts-expect-error the next row default also admits a null element
samples.next?.map(n => n.toFixed())
// @ts-expect-error JSON conversion preserves the null in the default
samples.stored?.map(n => n.toFixed())
samples.empty?.map(n => n.toFixed())

const renamed = Table.make("qb_renamed_defaults", {
  id: Column.int(),
  doc: Pg.Column.jsonb(Schema.Struct({ v: Schema.NumberFromString }).pipe(Schema.encodeKeys({ v: "n" }))).pipe(Column.nullable)
})
const order = { orderBy: [{ value: renamed.id }] } as const
const values = Pg.Function.arrayAgg(renamed.doc)
const next = Query.lead(values, { spec: order, default: [{ v: 11 }] })
const renamedWindows = Query.select({
  next, stored: Pg.Jsonb.toJsonb(next),
  previous: Pg.Jsonb.buildObject({ docs: Query.lag(values, { spec: order, default: [{ v: 11 }] }) }),
  empty: Pg.Jsonb.toJsonb(Query.lead(values, { spec: order, default: [] })),
  nullable: Pg.Jsonb.toJsonb(Query.lead(values, { spec: order, default: [null] }))
}).pipe(Query.from(renamed), Query.where(Query.isNotNull(renamed.doc)), Query.groupBy(renamed.id))
type Renamed = Query.ResultRow<typeof renamedWindows>
type EncodedDocs = readonly { readonly n: string }[] | null
type StoredNext = Expect<Equal<Renamed["stored"], EncodedDocs>>
type StoredPrevious = Expect<Equal<Renamed["previous"]["docs"], EncodedDocs>>
type StoredEmpty = Expect<Equal<Renamed["empty"], EncodedDocs>>
declare const renamedRow: Renamed
renamedRow.next?.map(x => x.v.toFixed())
renamedRow.stored?.map(x => x.n.toUpperCase())
// @ts-expect-error the explicit null default still contributes a nullable element
renamedRow.nullable?.map(x => x.n)

const readings = Table.make("converted_readings", {
  id: Column.int(), value: Column.text().pipe(Column.schema(Schema.NumberFromString))
})
const arm = Query.select({ numbers: Pg.Function.arrayAgg(readings.value) }).pipe(
  Query.from(ids), Query.leftJoin(readings, Query.eq(readings.id, ids.id))
)
const scalarNumbers = Query.scalar(Query.union(arm, arm))
const derivedNumbers = Query.values([{ numbers: scalarNumbers }]).pipe(Query.as("derived_numbers"))
const earlier = Query.lag(scalarNumbers, { spec: { orderBy: [{ value: ids.id }] }, default: [3] })
const nestedNumbers = Query.select({
  direct: scalarNumbers, previous: earlier, stored: Pg.Jsonb.toJsonb(earlier)
}).pipe(Query.from(ids))
const wrappedNumbers = Query.select({ values: derivedNumbers.numbers }).pipe(Query.from(derivedNumbers))
type Nested = Query.ResultRow<typeof nestedNumbers>
type Wrapped = Query.ResultRow<typeof wrappedNumbers>
type NativeNumbers = readonly (number | null)[] | null
type DirectNumbers = Expect<Equal<Nested["direct"], NativeNumbers>>
type DerivedNumbers = Expect<Equal<Wrapped["values"], NativeNumbers>>
declare const nested: Nested
nested.previous?.map(n => n?.toFixed())
nested.stored?.map(n => n?.toUpperCase())
// @ts-expect-error the left join still contributes null elements inside a scalar subquery
nested.direct?.map(n => n.toFixed())
// @ts-expect-error a previous row can contain null elements even with a default
nested.previous?.map(n => n.toFixed())
// @ts-expect-error stored JSON contains nullable strings
nested.stored?.map(n => n.toUpperCase())

const outerArray = Query.select({ docs: native.pipe(Aggregate.orderBy(ids.id)) })
const outerJson = Query.select({ docs: Pg.Function.jsonbAgg(docs.data).pipe(Aggregate.orderBy(ids.id)) })
const correlated = Query.select({
  decoded: Query.scalar(outerArray), stored: Query.scalar(outerJson), converted: Pg.Jsonb.toJsonb(Query.scalar(outerArray))
}).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)))
type Correlated = Expect<Equal<Query.ResultRow<typeof correlated>, {
  readonly decoded: readonly (Decoded | null)[] | null
  readonly stored: readonly (Stored | null)[] | null
  readonly converted: readonly (Stored | null)[] | null
}>>
declare const nullableRow: Query.ResultRow<typeof correlated>
// @ts-expect-error the outer join can contribute a null array element
nullableRow.decoded?.map(x => x.count)
// @ts-expect-error stored JSON includes the same null element
nullableRow.stored?.map(x => x.price)
const narrowed = correlated.pipe(Query.where(Query.isNotNull(docs.id)))
declare const presentRow: Query.ResultRow<typeof narrowed>
presentRow.decoded?.map(x => x.count.toFixed())
presentRow.stored?.map(x => x.price.toUpperCase())
// @ts-expect-error a set operand must already have all its sources
Query.union(outerArray, outerArray)
const local = Table.make("local_order", { id: Column.int() })
const mixed = Query.select({ docs: native.pipe(Aggregate.orderBy(local.id)) }).pipe(Query.from(local))
const localWindow = Query.select({ docs: Query.over(native, { orderBy: [{ value: local.id }] }) })
  .pipe(Query.from(local), Query.where(Query.isNotNull(docs.id)), Query.limit(1))
const ownSource = Query.select({
  all: Query.scalar(mixed), present: Query.scalar(mixed.pipe(Query.where(Query.isNotNull(docs.id)))),
  windowed: Query.scalar(localWindow)
}).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)))
type OwnSource = Expect<Equal<Query.ResultRow<typeof ownSource>, {
  readonly all: readonly (Decoded | null)[] | null
  readonly present: readonly Decoded[] | null
  readonly windowed: readonly Decoded[] | null
}>>

const lateral = Query.select({
  id: docs.id,
  decoded: native.pipe(Aggregate.orderBy(local.id)),
  details: { stored: Pg.Function.jsonbAgg(docs.data).pipe(Aggregate.orderBy(local.id)) }
}).pipe(Query.from(local), Query.lateral("by_document"))
const perDocument = Query.select({
  decoded: lateral.decoded, stored: lateral.details.stored, converted: Pg.Jsonb.toJsonb(lateral.decoded)
}).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)), Query.crossJoin(lateral))
type Lateral = Expect<Equal<Query.ResultRow<typeof perDocument>, Query.ResultRow<typeof correlated>>>
declare const lateralRow: Query.ResultRow<typeof perDocument>
// @ts-expect-error a CROSS JOIN LATERAL does not make an earlier left join required
lateralRow.decoded?.map(x => x.count)
// @ts-expect-error JSON elements keep the same SQL nulls
lateralRow.stored?.map(x => x.price)
const matched = perDocument.pipe(Query.where(Query.isNotNull(docs.id)))
type Matched = Expect<Equal<Query.ResultRow<typeof matched>, Query.ResultRow<typeof narrowed>>>

const offset = Query.lag(Query.as(lateral.decoded, "readings"), { spec: ordered, default: [{ count: 7 }] })
const lateralWindows = Query.select({
  previous: Pg.Jsonb.toJsonb(offset),
  next: Query.lead(Query.scalar(mixed), { spec: ordered, default: [{ count: 8 }] }),
  first: Pg.Function.firstValue(lateral.decoded, ordered),
  last: Query.lastValue(lateral.details.stored, ordered)
}).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)), Query.crossJoin(lateral))
type NullableWindows = Expect<Equal<Query.ResultRow<typeof lateralWindows>, {
  readonly previous: readonly (Stored | null)[] | null
  readonly next: readonly (Decoded | null)[] | null
  readonly first: readonly (Decoded | null)[] | null
  readonly last: readonly (Stored | null)[] | null
}>>
declare const offsetRow: Query.ResultRow<typeof lateralWindows>
// @ts-expect-error lag defaults do not replace null elements in a previous row
offsetRow.previous?.map(x => x.price)
const narrowedWindows = lateralWindows.pipe(Query.where(Query.isNotNull(docs.id)))
declare const filteredWindow: Query.ResultRow<typeof narrowedWindows>
filteredWindow.previous?.map(x => x.price.toUpperCase())
filteredWindow.next?.map(x => x.count.toFixed())

const projectedIds = Query.select({
  direct: Pg.Function.arrayAgg(lateral.id),
  wrapped: Pg.Function.arrayAgg(Query.abs(lateral.id)),
  json: Pg.Function.jsonbAgg(Query.coalesce(lateral.id, null)),
  guarded: Pg.Function.arrayAgg(Query.case().when(Query.isNotNull(lateral.id), lateral.id).else(0)),
  fromOuter: Pg.Function.jsonbAgg(Query.case().when(Query.isNotNull(docs.id), Query.abs(lateral.id)).else(0))
}).pipe(Query.from(ids), Query.leftJoin(docs, Query.eq(ids.id, docs.id)), Query.crossJoin(lateral))
type LateralIds = Expect<Equal<Query.ResultRow<typeof projectedIds>, {
  readonly direct: NativeNumbers
  readonly wrapped: NativeNumbers
  readonly json: NativeNumbers
  readonly guarded: readonly number[] | null
  readonly fromOuter: readonly number[] | null
}>>
declare const idRow: Query.ResultRow<typeof projectedIds>
// @ts-expect-error ABS propagates NULL from the lateral input
idRow.wrapped?.map(n => n.toFixed())
// @ts-expect-error COALESCE with a NULL fallback can still produce NULL
idRow.json?.map(n => n.toFixed())
const presentIds = projectedIds.pipe(Query.where(Query.isNotNull(lateral.id)))
declare const usableIds: Query.ResultRow<typeof presentIds>
usableIds.direct?.map(n => n.toFixed())
usableIds.wrapped?.map(n => n.toFixed())
usableIds.json?.map(n => n.toFixed())

// Reusing the outer table name inside a second LATERAL or a scalar query
// leaves the first LATERAL's reference bound to the nullable outer table.
const original = Query.select({
  entry: docs.id, obj: Pg.Jsonb.buildObject({ id: docs.id })
}).pipe(Query.lateral("original"))
const secondLateral = Query.select({
  entry: original.entry, obj: original.obj, local: docs.id,
  guarded: Query.case().when(Query.isNotNull(docs.id), Query.abs(original.entry)).else(0)
}).pipe(Query.from(docs), Query.lateral("secondLateral"))
const outerJoin = Query.leftJoin(docs, Query.eq(ids.id, docs.id))
const shadowed = Query.select({
  entries: Pg.Function.arrayAgg(secondLateral.entry),
  objects: Pg.Function.jsonbAgg(secondLateral.obj),
  locals: Pg.Function.arrayAgg(secondLateral.local),
  guarded: Pg.Function.arrayAgg(secondLateral.guarded)
}).pipe(Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(secondLateral))
type Shadowed = Query.ResultRow<typeof shadowed>
type OuterEntries = Expect<Equal<Shadowed["entries"], NativeNumbers>>
type OuterGuarded = Expect<Equal<Shadowed["guarded"], NativeNumbers>>
type LocalEntries = Expect<Equal<Shadowed["locals"], readonly number[] | null>>
declare const shadowedRow: Shadowed
// @ts-expect-error the local docs.id cannot make the outer one required
shadowedRow.objects?.map(obj => obj.id.toFixed())
const narrowedShadow = shadowed.pipe(Query.where(Query.isNotNull(docs.id)))
declare const narrowedRow: Query.ResultRow<typeof narrowedShadow>
narrowedRow.entries?.map(n => n.toFixed())
narrowedRow.objects?.map(obj => obj.id.toFixed())
const byLocal = Aggregate.orderBy(docs.id)
const shadowedScalars = Query.select({
  native: Query.scalar(Query.select({ v: Pg.Function.arrayAgg(original.entry).pipe(byLocal) }).pipe(Query.from(docs))),
  json: Query.scalar(Query.select({ v: Pg.Function.jsonbAgg(original.entry).pipe(byLocal) }).pipe(Query.from(docs)))
}).pipe(Query.from(ids), outerJoin, Query.crossJoin(original))
type NestedScalars = Expect<Equal<Query.ResultRow<typeof shadowedScalars>, {
  readonly native: NativeNumbers
  readonly json: NativeNumbers
}>>
const presentEntry = Query.select({ entry: original.entry }).pipe(
  Query.where(Query.isNotNull(docs.id)), Query.lateral("present")
)
const filteredEntry = Query.select({ entry: presentEntry.entry }).pipe(
  Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(presentEntry)
)
type InnerWhere = Expect<Equal<Query.ResultRow<typeof filteredEntry>["entry"], number>>

// A local ids alias cannot inherit outer ON/WHERE facts. It also cannot
// prevent a WHERE on docs from refining an earlier lateral reference.
const innerJoin = Query.leftJoin(ids, Query.eq(local.id, ids.id))
const captured = Query.select({
  entry: original.entry, obj: original.obj, missing: ids.id,
  localObj: Pg.Jsonb.buildObject({ id: ids.id })
}).pipe(Query.from(local), innerJoin, Query.where(present), Query.lateral("captured"))
const captures = Query.select({
  entries: Pg.Function.arrayAgg(captured.entry), objects: Pg.Function.jsonbAgg(captured.obj),
  missing: Pg.Function.arrayAgg(captured.missing), local: Pg.Function.jsonbAgg(captured.localObj)
}).pipe(Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(captured))
declare const capturedRow: Query.ResultRow<typeof captures>
capturedRow.entries?.map(n => n.toFixed())
capturedRow.objects?.map(obj => obj.id.toFixed())
type LocalNulls = Expect<Equal<typeof capturedRow.missing, NativeNumbers>>
// @ts-expect-error docs.id IS NOT NULL applies to an outer join using a different ids
capturedRow.local?.map(obj => obj.id.toFixed())
const inside = Query.select({ v: Pg.Function.arrayAgg(ids.id) }).pipe(Query.from(local), innerJoin, Query.where(present))
const scalarLocal = Query.select({ v: Query.scalar(inside) }).pipe(Query.from(ids), outerJoin)
type ScalarLocalNulls = Expect<Equal<Query.ResultRow<typeof scalarLocal>["v"], NativeNumbers>>
const unfiltered = Query.select({ entry: original.entry, missing: ids.id })
  .pipe(Query.from(local), innerJoin, Query.lateral("unfiltered"))
const outside = Query.select({ entry: unfiltered.entry, missing: unfiltered.missing }).pipe(
  Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(unfiltered),
  Query.where(Query.and(present, Query.not(Query.isNull(ids.id))))
)
type OuterWhere = Expect<Equal<Query.ResultRow<typeof outside>, { readonly entry: number; readonly missing: number | null }>>

const prev = Query.select({
  entry: docs.id, marker: ids.id, obj: Pg.Jsonb.buildObject({ id: docs.id }),
  nested: { wrapped: Query.abs(docs.id) }
}).pipe(Query.lateral("prev"))
const joinPrev = Query.leftJoin(prev, Query.eq(prev.marker, ids.id))
const missingEntry = Query.where(Query.isNull(prev.entry))
const prevFields = { marker: prev.marker, obj: prev.obj }
const missingValue = Query.select(prevFields).pipe(Query.from(ids), outerJoin, joinPrev, missingEntry)
const missingValues = Query.select({
  markers: Pg.Function.arrayAgg(prev.marker), objects: Pg.Function.jsonbAgg(prev.obj)
}).pipe(Query.from(ids), outerJoin, joinPrev, missingEntry)
const prevRow: Query.ResultRow<typeof missingValue> = { marker: 1, obj: { id: null } }
const prevGroup: Query.ResultRow<typeof missingValues> = { markers: [1], objects: [{ id: null }] }
type PrevMarkers = Expect<Equal<Query.ResultRow<typeof missingValues>["markers"], NativeNumbers>>
const missingWrapped = Query.select(prevFields).pipe(
  Query.from(ids), outerJoin, joinPrev, Query.where(Query.isNull(prev.nested.wrapped))
)
type NestedWitness = Expect<Equal<Query.ResultRow<typeof missingWrapped>, Query.ResultRow<typeof missingValue>>>
const absentPrev = Query.select(prevFields).pipe(
  Query.from(ids), outerJoin, Query.leftJoin(prev, Query.eq(ids.id, 1)), Query.where(Query.isNull(prev.marker))
)
type AbsentPrev = Expect<Equal<Query.ResultRow<typeof absentPrev>, { readonly marker: null; readonly obj: null }>>
// The same WHERE may be added before the join. The marker test must not
// influence whether that marker is required in the original projection.
const earlyAbsent = Query.select(prevFields).pipe(
  Query.from(ids), outerJoin, Query.where(Query.isNull(prev.marker)), Query.leftJoin(prev, Query.eq(ids.id, 1))
)
type EarlyAbsent = Expect<Equal<Query.ResultRow<typeof earlyAbsent>, Query.ResultRow<typeof absentPrev>>>
// @ts-expect-error a required marker can be NULL only if the lateral row is absent
const impossiblePrev: Query.ResultRow<typeof absentPrev> = { marker: null, obj: { id: null } }

const field = original.obj.id
const fieldAlias = Query.select({ entry: field }).pipe(Query.lateral("field_alias"))
const fieldAgain = Query.select({ entry: fieldAlias.entry }).pipe(Query.lateral("field_again"))
const fields = Query.select({
  direct: Pg.Function.arrayAgg(field),
  projected: Pg.Function.arrayAgg(fieldAlias.entry),
  stored: Pg.Function.jsonbAgg(fieldAgain.entry),
  labels: Pg.Function.arrayAgg(Pg.Jsonb.typeOf(field)),
  inspected: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(fieldAlias.entry)),
  coalesced: Pg.Function.jsonbAgg(Query.coalesce(fieldAlias.entry, Pg.Jsonb.toJsonb(3)))
}).pipe(Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(fieldAlias), Query.crossJoin(fieldAgain))
type Labels = readonly ("number" | "null")[] | null
type JsonFieldNulls = Expect<Equal<Query.ResultRow<typeof fields>, {
  readonly direct: NativeNumbers
  readonly projected: NativeNumbers
  readonly stored: NativeNumbers
  readonly labels: Labels
  readonly inspected: Labels
  readonly coalesced: NativeNumbers
}>>
declare const fieldRow: Query.ResultRow<typeof fields>
// @ts-expect-error a JSON null stored by the builder survives lateral projection
fieldRow.projected?.map(x => x.toFixed())
// @ts-expect-error jsonb_typeof reports the string "null" for those rows
const numberLabels: readonly "number"[] | null = fieldRow.labels
const knownFields = fields.pipe(Query.where(Query.isNotNull(docs.id)))
declare const knownFieldRow: Query.ResultRow<typeof knownFields>
knownFieldRow.projected?.map(x => x.toFixed())
const knownLabels: readonly "number"[] | null = knownFieldRow.labels

const fieldFallback = Query.coalesce(field, Pg.Jsonb.toJsonb(3))
const fieldBranch = Query.case().when(Query.eq(ids.id, 1), field).else(Pg.Jsonb.toJsonb(3))
const choices = Query.select({ fieldFallback, fieldBranch }).pipe(Query.lateral("choices"))
const chosen = Query.select({
  fallback: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(fieldFallback)),
  branch: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(fieldBranch)),
  projected: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(choices.fieldBranch)),
  entries: Pg.Function.jsonbAgg(choices.fieldFallback),
  nested: Pg.Function.jsonbAgg(Query.coalesce(fieldBranch, Pg.Jsonb.toJsonb(4)))
}).pipe(Query.from(ids), outerJoin, Query.crossJoin(original), Query.crossJoin(choices))
type Chosen = Expect<Equal<Query.ResultRow<typeof chosen>, {
  readonly fallback: Labels
  readonly branch: Labels
  readonly projected: Labels
  readonly entries: NativeNumbers
  readonly nested: NativeNumbers
}>>
const cteItem = Pg.Jsonb.get(Pg.Jsonb.buildObject({ id: docs.id }), Pg.Jsonb.key("id"))
const cteFields = Query.select({
  item: cteItem, fallback: Query.coalesce(cteItem, Pg.Jsonb.toJsonb(3)),
  branch: Query.case().when(Query.eq(ids.id, 1), cteItem).else(Pg.Jsonb.toJsonb(3)),
  scalar: Query.scalar(Query.select({ value: cteItem }))
}).pipe(Query.from(ids), outerJoin, Query.with("items"))
const fromCte = Query.select({
  direct: Pg.Function.jsonbAgg(cteFields.item), labels: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(cteFields.item)),
  fallback: Pg.Function.jsonbAgg(Query.coalesce(cteFields.fallback, Pg.Jsonb.toJsonb(4))),
  branch: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(cteFields.branch)),
  scalar: Pg.Function.jsonbAgg(Query.coalesce(cteFields.scalar, Pg.Jsonb.toJsonb(4)))
}).pipe(Query.from(cteFields), Query.where(Query.isNotNull(cteFields.item)))
type FromCte = Expect<Equal<Query.ResultRow<typeof fromCte>, {
  readonly direct: NativeNumbers
  readonly labels: Labels
  readonly fallback: NativeNumbers
  readonly branch: Labels
  readonly scalar: NativeNumbers
}>>
declare const cteRow: Query.ResultRow<typeof fromCte>
// @ts-expect-error IS NOT NULL cannot remove a stored JSON null
cteRow.direct?.map(x => x.toFixed())

const setBase = Query.select({ id: ids.id, item: cteItem, sql: Pg.Jsonb.toJsonb(docs.id) }).pipe(Query.from(ids), outerJoin)
const arms = Query.unionAll(setBase.pipe(Query.where(present)), setBase.pipe(Query.where(Query.isNull(docs.id))))
const setCte = arms.pipe(Query.with("items"))
const setFields = Query.select({
  stored: Pg.Function.jsonbAgg(setCte.item),
  types: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(setCte.item)),
  fallback: Pg.Function.jsonbAgg(Query.coalesce(setCte.item, Pg.Jsonb.toJsonb(4))),
  sqlTypes: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(setCte.sql)),
  sqlFallback: Pg.Function.jsonbAgg(Query.coalesce(setCte.sql, Pg.Jsonb.toJsonb(4)))
}).pipe(Query.from(setCte))
type SetFields = Expect<Equal<Query.ResultRow<typeof setFields>, {
  readonly stored: NativeNumbers
  readonly types: Labels
  readonly fallback: NativeNumbers
  readonly sqlTypes: readonly ("number" | null)[] | null
  readonly sqlFallback: readonly number[] | null
}>>
const nestedSet = Query.unionAll(arms, setBase).pipe(Query.as("nested"))
const repeated = Query.select({ items: Pg.Function.jsonbAgg(nestedSet.item) }).pipe(Query.from(nestedSet))
type NestedSet = Expect<Equal<Query.ResultRow<typeof repeated>["items"], NativeNumbers>>
const onlyMissing = Query.select({ item: cteItem }).pipe(Query.from(ids), outerJoin, Query.where(Query.eq(ids.id, 1)))
const scalarItem = Query.coalesce(Query.scalar(Query.union(onlyMissing, onlyMissing)), Pg.Jsonb.toJsonb(4))
const scalarFields = Query.select({ items: Pg.Function.jsonbAgg(scalarItem), labels: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(scalarItem)) })
type ScalarFields = Expect<Equal<Query.ResultRow<typeof scalarFields>, { readonly items: NativeNumbers; readonly labels: Labels }>>
declare const scalarFieldRow: Query.ResultRow<typeof scalarFields>
// @ts-expect-error the scalar set returns a stored null, which survives COALESCE
scalarFieldRow.items?.map(x => x.toFixed())

const arrayField = Pg.Jsonb.get(Pg.Jsonb.buildArray(docs.id), Pg.Jsonb.index(0))
const arrayBranch = Query.case().when(Query.eq(ids.id, 1), arrayField).else(arrayField)
const arrayFields = Query.select({
  direct: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(arrayField)),
  branch: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(arrayBranch)),
  first: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(Pg.Jsonb.get(Pg.Jsonb.buildArray(docs.id, ids.id), Pg.Jsonb.index(0))))
}).pipe(Query.from(ids), outerJoin)
const actualLabels: Query.ResultRow<typeof arrayFields> = {
  direct: ["null", "number"], branch: ["null", "number"], first: ["null", "number"]
}
const arrayControl = Query.select({ label: Pg.Jsonb.typeOf(arrayField), item: arrayField }).pipe(Query.from(docs))
const requiredField: Query.ResultRow<typeof arrayControl> = { label: "number", item: 2 }
// @ts-expect-error element labels remain precise
const wrongField: Query.ResultRow<typeof arrayControl> = { label: "string", item: 2 }

const tuple = Pg.Jsonb.buildArray(ids.id, "ok")
declare const index: number
declare const either: 0 | 1
declare const backwards: 0 | -1 | 8
const target = Pg.Jsonb.index(index)
const choice = Pg.Jsonb.index(either)
const dynamicItem = Pg.Jsonb.get(tuple, target)
const tuples = Query.select({
  values: Pg.Function.jsonbAgg(dynamicItem), labels: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(dynamicItem)),
  changed: Pg.Function.jsonbAgg(Pg.Jsonb.set(tuple, target, true)),
  inserted: Pg.Function.jsonbAgg(Pg.Jsonb.insert(tuple, target, true)),
  removed: Pg.Function.jsonbAgg(Pg.Jsonb.remove(tuple, target))
}).pipe(Query.from(ids))
type TupleRows = Query.ResultRow<typeof tuples>
type AnyIndex = Expect<Equal<TupleRows["values"], readonly (number | "ok" | null)[] | null>>
const tupleRow: TupleRows = {
  values: [1, "ok", null], labels: ["number", "string", null],
  changed: [[1, true]], inserted: [[1, true, "ok"]], removed: [[1]]
}
// @ts-expect-error a dynamic index can return a string
tupleRow.values?.map(x => x?.toFixed())
// @ts-expect-error the tuple has no boolean element
const impossibleLabels: TupleRows["labels"] = ["boolean"]
const fixedIndexes = Query.select({
  first: Pg.Jsonb.get(tuple, Pg.Jsonb.index(0)), last: Pg.Jsonb.get(tuple, Pg.Jsonb.index(-1)),
  either: Pg.Jsonb.get(tuple, choice), backwards: Pg.Jsonb.get(tuple, Pg.Jsonb.index(backwards)),
  changed: Pg.Jsonb.set(tuple, choice, true), inserted: Pg.Jsonb.insert(tuple, choice, true),
  removed: Pg.Jsonb.remove(tuple, choice)
}).pipe(Query.from(ids))
type FixedIndexes = Expect<Equal<Query.ResultRow<typeof fixedIndexes>, {
  readonly first: number
  readonly last: "ok"
  readonly either: number | "ok"
  readonly backwards: number | "ok" | null
  readonly changed: readonly [true, "ok"] | readonly [number, true]
  readonly inserted: readonly [true, number, "ok"] | readonly [number, true, "ok"]
  readonly removed: readonly [number] | readonly ["ok"]
}>>

const position = Schema.Int.pipe(Schema.brand("Position"), Schema.brand("Index"))
const branded = Pg.Jsonb.index(position.make(1))
const brandedItem = Pg.Jsonb.get(tuple, branded)
const brandedRows = Query.select({
  values: Pg.Function.jsonbAgg(brandedItem), labels: Pg.Function.jsonbAgg(Pg.Jsonb.typeOf(brandedItem)),
  changed: Pg.Function.jsonbAgg(Pg.Jsonb.set(tuple, branded, true)),
  inserted: Pg.Function.jsonbAgg(Pg.Jsonb.insert(tuple, branded, true)),
  removed: Pg.Function.jsonbAgg(Pg.Jsonb.remove(tuple, branded))
}).pipe(Query.from(ids))
type BrandedIndex = Expect<Equal<Query.ResultRow<typeof brandedRows>, TupleRows>>

const objectTuple = Pg.Jsonb.buildArray(Pg.Jsonb.buildObject({ a: ids.id }), Pg.Jsonb.buildObject({ a: "ok" as const }))
const mixedTuple = Pg.Jsonb.buildArray("ok", Pg.Jsonb.buildObject({ a: ids.id }))
const mixedPath = Pg.Jsonb.focus().index(either).key("a")
const second = Schema.Literal(1).pipe(Schema.brand("Second"), Schema.brand("Index")).make(1)
const oneOf = Schema.Literals([0, 1]).pipe(Schema.brand("Either"), Schema.brand("Index")).make(1)
const nestedIndexes = Query.select({
  item: Pg.Jsonb.get(objectTuple, mixedPath),
  piped: objectTuple.pipe(Pg.Jsonb.get(mixedPath)),
  segments: objectTuple.pipe(Pg.Jsonb.index(oneOf), Pg.Jsonb.key("a")),
  portable: objectTuple.pipe(Json.get(mixedPath)),
  portableSegments: objectTuple.pipe(Json.index(oneOf), Json.key("a")),
  narrowed: Pg.Jsonb.get(mixedTuple, Pg.Jsonb.focus().index(second).key("a")),
  last: Pg.Jsonb.get(tuple, Pg.Jsonb.index(second))
}).pipe(Query.from(ids))
type NestedIndexes = Expect<Equal<Query.ResultRow<typeof nestedIndexes>, {
  readonly item: number | "ok"
  readonly piped: number | "ok"
  readonly segments: number | "ok"
  readonly portable: number | "ok"
  readonly portableSegments: number | "ok"
  readonly narrowed: number
  readonly last: "ok"
}>>
// @ts-expect-error index 0 is a string and has no object keys
Pg.Jsonb.get(mixedTuple, mixedPath)
// @ts-expect-error portable paths also require all branches to be valid
Json.get(mixedTuple, mixedPath)
// @ts-expect-error invalid alternatives cannot be converted to text
Pg.Jsonb.accessText(mixedTuple, mixedPath)
// @ts-expect-error the curried form is checked against the actual stored shape
mixedTuple.pipe(Pg.Jsonb.get(mixedPath))
// @ts-expect-error the portable curried form checks the actual stored shape
mixedTuple.pipe(Json.get(mixedPath))
// @ts-expect-error a piped key must work for every possible preceding index
mixedTuple.pipe(Pg.Jsonb.index(either), Pg.Jsonb.key("a"))
// @ts-expect-error the portable key also checks every possible index
mixedTuple.pipe(Json.index(either), Json.key("a"))
// @ts-expect-error unresolved union paths are invalid for piped delete
mixedTuple.pipe(Pg.Jsonb.delete(mixedPath))
// @ts-expect-error unresolved union paths are invalid for piped remove
mixedTuple.pipe(Pg.Jsonb.remove(mixedPath))
// @ts-expect-error replace requires the target key to be reachable
mixedTuple.pipe(Pg.Jsonb.replace(mixedPath, true))
// @ts-expect-error the string branch cannot be updated by key
Pg.Jsonb.set(mixedTuple, mixedPath, true)
// @ts-expect-error the string branch cannot be inserted into by key
Pg.Jsonb.insert(mixedTuple, mixedPath, true)
// @ts-expect-error the string branch cannot be deleted from by key
Pg.Jsonb.remove(mixedTuple, mixedPath)

const deleteObject = Pg.Jsonb.buildObject({ b: "hello" as const })
const deleteKey = Pg.Jsonb.key("b")
const deleteAccess = Pg.Jsonb.get(deleteObject, deleteKey)
const maybePath = Math.random() < 0.5
Pg.Function.jsonbAgg(Pg.Jsonb.remove(deleteAccess))
Pg.Function.jsonbAgg(Pg.Jsonb.remove(Pg.Jsonb.get(deleteObject, deleteKey)))
// @ts-expect-error a path alone returns a function, so mixing it with a JSON access cannot produce a SQL expression
Pg.Function.jsonbAgg(Pg.Jsonb.remove(maybePath ? deleteKey : deleteAccess))
// @ts-expect-error one case has no target and the other indexes an object
Pg.Jsonb.delete(deleteObject, ...(maybePath ? [] as const : [Pg.Jsonb.index(0)] as const))
// @ts-expect-error an optional path cannot index the selected string
Pg.Jsonb.delete(deleteAccess, ...(maybePath ? [] as const : [Pg.Jsonb.index(0)] as const))

const objectOrString = Math.random() < 0.5 ? objectTuple : mixedTuple
const firstKey = Pg.Jsonb.focus().index(0).key("a")
const eitherKey = Math.random() < 0.5 ? firstKey : Pg.Jsonb.focus().index(1).key("a")
Pg.Jsonb.delete(objectTuple, eitherKey)
objectTuple.pipe(Pg.Jsonb.remove(eitherKey))
// @ts-expect-error the first element of one possible input is a string
Pg.Jsonb.delete(objectOrString, firstKey)
// @ts-expect-error remove applies the same check to all possible inputs
Pg.Jsonb.remove(objectOrString, firstKey)
// @ts-expect-error a valid alternative cannot hide the invalid first path
Pg.Jsonb.remove(mixedTuple, eitherKey)
// @ts-expect-error a bare document is missing the path to remove
Pg.Jsonb.remove(objectTuple)
// @ts-expect-error two paths without a base document do not identify a deletion
Pg.Jsonb.delete(firstKey, firstKey)

const jsonDocs = Table.make("lateral_json", {
  id: Column.int(), data: Pg.Column.jsonb(Schema.Struct({ v: Schema.Number })),
  items: Pg.Column.jsonb(Schema.Array(Schema.Number)), maybe: Pg.Column.jsonb(Schema.NullOr(Schema.Number))
})
const projected = Query.select({
  id: jsonDocs.id, data: jsonDocs.data, items: jsonDocs.items, maybe: jsonDocs.maybe
}).pipe(Query.from(local), Query.lateral("l"))
const jsonJoin = Query.leftJoin(jsonDocs, Query.eq(ids.id, jsonDocs.id))
const jsonFields = {
  edited: Pg.Jsonb.set(projected.data, Pg.Jsonb.key("v"), 42),
  removed: Pg.Jsonb.remove(projected.data, Pg.Jsonb.key("v")),
  stripped: Pg.Jsonb.stripNulls(projected.data), kind: Pg.Jsonb.typeOf(projected.data),
  length: Pg.Jsonb.length(projected.items), keys: Pg.Jsonb.keys(projected.data)
}
const metadata = Query.select(jsonFields).pipe(Query.from(ids), jsonJoin, Query.crossJoin(projected))
const missingMetadata: Query.ResultRow<typeof metadata> = {
  edited: null, removed: null, stripped: null, kind: null, length: null, keys: null
}
const jsonSummary = Query.select({
  edits: Pg.Function.jsonbAgg(jsonFields.edited), lengths: Pg.Function.arrayAgg(jsonFields.length)
}).pipe(Query.from(ids), jsonJoin, Query.crossJoin(projected))
type LateralLengths = Expect<Equal<Query.ResultRow<typeof jsonSummary>["lengths"], NativeNumbers>>
declare const summary: Query.ResultRow<typeof jsonSummary>
// @ts-expect-error a required lateral source can carry a missing JSON document
summary.lengths?.map(n => n.toFixed())
// @ts-expect-error the edit cannot turn a missing document into an object
summary.edits?.map(x => x.v)
const presentJson = metadata.pipe(Query.where(Query.isNotNull(jsonDocs.id)))
declare const jsonRow: Query.ResultRow<typeof presentJson>
jsonRow.length.toFixed()
jsonRow.keys.map(k => k.toUpperCase())

const base = Pg.Jsonb.buildObject({ v: ids.id })
const replacements = Query.select({
  scalar: Pg.Jsonb.set(base, Pg.Jsonb.key("v"), projected.id),
  document: Pg.Jsonb.set(base, Pg.Jsonb.key("v"), projected.data),
  inserted: Pg.Jsonb.insert(base, Pg.Jsonb.key("d"), projected.data),
  maybe: Pg.Jsonb.set(base, Pg.Jsonb.key("v"), projected.maybe),
  literal: Pg.Jsonb.set(base, Pg.Jsonb.key("v"), null)
}).pipe(Query.from(ids), jsonJoin, Query.crossJoin(projected))
declare const replacement: Query.ResultRow<typeof replacements>
// @ts-expect-error a missing scalar replacement makes the entire result SQL NULL
replacement.scalar.v
// @ts-expect-error the same rule applies to a JSON document
replacement.document.v
// @ts-expect-error jsonb_insert propagates SQL NULL
replacement.inserted.d
replacement.scalar?.v.toFixed()
replacement.document?.v.v.toFixed()
replacement.inserted?.d.v.toFixed()
// @ts-expect-error a present document can contain an explicitly allowed JSON null
replacement.maybe?.v.toFixed()
const literalNull: null = replacement.literal.v
const knownReplacements = replacements.pipe(Query.where(Query.isNotNull(jsonDocs.id)))
declare const knownReplacement: Query.ResultRow<typeof knownReplacements>
knownReplacement.scalar.v.toFixed()
knownReplacement.document.v.v.toFixed()
knownReplacement.inserted.d.v.toFixed()

const convertedKind = Pg.Jsonb.typeOf(Pg.Jsonb.toJsonb(projected.id))
const descriptions = Query.select({
  kind: convertedKind, portable: Json.typeOf(Json.toJson(projected.id)),
  sqlNull: Pg.Jsonb.typeOf(Pg.Jsonb.toJsonb(null)),
  jsonNull: Pg.Jsonb.typeOf(Pg.Jsonb.toJsonb(Query.literal(null)))
}).pipe(Query.from(ids), jsonJoin, Query.crossJoin(projected))
type LateralKinds = Expect<Equal<Query.ResultRow<typeof descriptions>, {
  readonly kind: "number" | null
  readonly portable: "number" | "null" | null
  readonly sqlNull: null
  readonly jsonNull: "null"
}>>
const kinds = Query.select({ values: Pg.Function.arrayAgg(convertedKind) })
  .pipe(Query.from(ids), jsonJoin, Query.crossJoin(projected))
declare const kindsRow: Query.ResultRow<typeof kinds>
// @ts-expect-error typeOf preserves SQL NULL through a PostgreSQL conversion
kindsRow.values?.map(k => k.toUpperCase())
const presentKinds = kinds.pipe(Query.where(Query.isNotNull(jsonDocs.id)))
declare const knownKinds: Query.ResultRow<typeof presentKinds>
knownKinds.values?.map(k => k.toUpperCase())

const optionalId = Table.make("optional_id", { id: Column.int() })
const joinId = Query.leftJoin(optionalId, Query.eq(ids.id, optionalId.id))
const absentId = Query.where(Query.isNull(optionalId.id))
const convertedId = Json.toJson(optionalId.id)
const mysqlKinds = Query.select({ kind: Mysql.Json.typeOf(convertedId) }).pipe(Query.from(ids), joinId)
const sqliteKinds = Query.select({ kind: Sqlite.Json.typeOf(convertedId) }).pipe(Query.from(ids), joinId)
const mysqlAbsent = mysqlKinds.pipe(absentId)
const sqliteAbsent = sqliteKinds.pipe(absentId)
const portableAbsent = Query.select({ kind: Json.typeOf(convertedId) }).pipe(Query.from(ids), joinId, absentId)
type MysqlLabel = Expect<Equal<Query.ResultRow<typeof mysqlAbsent>["kind"], "NULL">>
type SqliteLabel = Expect<Equal<Query.ResultRow<typeof sqliteAbsent>["kind"], "null">>
type PortableLabel = Expect<Equal<Query.ResultRow<typeof portableAbsent>["kind"], "null" | null>>
// @ts-expect-error MySQL inspects a JSON null after conversion
const mysqlSqlNull: Query.ResultRow<typeof mysqlKinds> = { kind: null }
// @ts-expect-error SQLite inspects a JSON null after conversion
const sqliteSqlNull: Query.ResultRow<typeof sqliteKinds> = { kind: null }

// Editing a path within a document and editing the value read from that path
// have different roots. PostgreSQL rejects attempts to edit a scalar root.
const shape = Schema.Struct({ a: Schema.Number })
const nullableJson = Table.make("nullable_json_values", {
  doc: Pg.Column.jsonb(Schema.NullOr(shape)),
  sqlNullable: Pg.Column.jsonb(shape).pipe(Column.nullable),
  optional: Pg.Column.jsonb(Schema.Struct({ item: Schema.optionalKey(shape) })),
  items: Pg.Column.jsonb(Schema.Array(Schema.NullOr(shape))),
  box: Pg.Column.jsonb(Schema.Struct({ item: Schema.NullOr(shape) }))
})
const item = Pg.Jsonb.get(nullableJson.items, Pg.Jsonb.index(0))
const editedField = Pg.Jsonb.get(nullableJson.doc, Pg.Jsonb.key("a"))
const sqlField = Pg.Jsonb.get(nullableJson.sqlNullable, Pg.Jsonb.key("a"))
sqlField.pipe(Pg.Jsonb.set(1))
Pg.Jsonb.remove(nullableJson.optional.item, Pg.Jsonb.key("a"))
Pg.Jsonb.set(Pg.Jsonb.get(nullableJson.optional, Pg.Jsonb.key("item")), Pg.Jsonb.key("a"), 1)
// @ts-expect-error stored JSON null cannot be the root of a deletion
Pg.Jsonb.remove(nullableJson.doc, Pg.Jsonb.key("a"))
// @ts-expect-error stored JSON null cannot be the root of an insertion
Pg.Jsonb.insert(nullableJson.doc, Pg.Jsonb.key("other"), 1)
// @ts-expect-error stored JSON null cannot be the root of an update
Pg.Jsonb.set(nullableJson.doc, Pg.Jsonb.key("a"), 1)
// @ts-expect-error a hit may be a stored null, unlike an absent array item
Pg.Jsonb.remove(item, Pg.Jsonb.key("a"))
// @ts-expect-error property access also preserves a stored null
Pg.Jsonb.insert(nullableJson.box.item, Pg.Jsonb.key("other"), 1)
// @ts-expect-error the terminal field may itself contain JSON null
Pg.Jsonb.set(Pg.Jsonb.get(nullableJson.box, Pg.Jsonb.key("item")), Pg.Jsonb.key("a"), 1)
// @ts-expect-error editing an access path still requires an editable root
editedField.pipe(Pg.Jsonb.delete)
// @ts-expect-error a piped field edit has the same root as the explicit form
editedField.pipe(Pg.Jsonb.set(1))
// @ts-expect-error editing a field may target a document containing JSON null
Pg.Jsonb.insert(editedField, 1)
