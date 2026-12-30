import { Checked, Column, Query as Q, Scalar, Selection, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"
import * as Schema from "effect/Schema"

type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T

const one = Q.select({ x: Q.literal(1) })
const two = Q.select({ x: Q.literal(2) })
const absent = Q.select({ x: Q.literal(null) })
const union = Q.unionAll(two, one)
const intersection = Q.intersect(two, one)
const difference = Q.except(two, one)
type Choices = Assert<Equal<Q.ResultRow<typeof union>, { readonly x: 1 | 2 }>>
type IntersectLeft = Assert<Equal<Q.ResultRow<typeof intersection>, { readonly x: 2 }>>
type ExceptLeft = Assert<Equal<Q.ResultRow<typeof difference>, { readonly x: 2 }>>
const numericKeys = Q.unionAll(Q.select({ 0: Q.literal(1) }), Q.select({ "0": Q.literal(2) }))
type NumericKeys = Assert<Equal<Q.ResultRow<typeof numericKeys>[0], 1 | 2>>
const nullable = Q.unionAll(absent, two)
const reversed = Q.unionAll(two, absent)
type Widen = Assert<Equal<Q.ResultRow<typeof nullable>["x"], 2 | null>>
type Same = Assert<Equal<Q.ResultRow<typeof nullable>, Q.ResultRow<typeof reversed>>>
const asTable = nullable.pipe(Q.as("choices"))
const throughTable = Q.select({ x: asTable.x }).pipe(Q.from(asTable))
type Rebound = Assert<Equal<Q.ResultRow<typeof throughTable>["x"], 2 | null>>

const first = Q.select({ n: Q.literal(1), info: { state: Q.literal("open"), reason: Q.literal(null) } })
const last = Q.select({ info: { reason: Q.literal("done"), state: Q.literal("closed") }, n: Q.literal(2) })
const both = Q.unionAll(first, last)
type Pair = Q.ResultRow<typeof both>
const source = both.pipe(Q.as("branches"))
const unchanged = Q.select({ ...source.columns }).pipe(Q.from(source))
type ReboundPair = Assert<Equal<Q.ResultRow<typeof unchanged>, Pair>>
const nested = Q.unionAll(both, first)
type NestedPair = Assert<Equal<Q.ResultRow<typeof nested>, Pair>>
const open: Pair = { n: 1, info: { state: "open", reason: null } }
const closed: Pair = { n: 2, info: { state: "closed", reason: "done" } }
// @ts-expect-error Columns from two different branches cannot be combined.
const hybrid: Pair = { n: 2, info: { state: "open", reason: null } }
// @ts-expect-error Literal unions do not widen to all numbers.
const extra: Q.ResultRow<typeof union> = { x: 3 }
// @ts-expect-error Mismatched paths are not positional alternatives.
Q.unionAll(first, Q.select({ info: { reason: Q.literal(null) }, n: Q.literal(1) }))
// @ts-expect-error Dotted names cannot stand in for nested paths.
Q.unionAll(first, Q.select({ "info.state": Q.literal("open"), "info.reason": Q.literal(null), n: Q.literal(1) }))
// @ts-expect-error PostgreSQL has no common SQL type for boolean and number.
Q.unionAll(one, Q.select({ x: Q.literal(true) }))
// @ts-expect-error A nested compound has the promoted type of its non-null arm.
Q.unionAll(nullable, Q.select({ x: Q.literal(false) }))

const double = Q.select({ x: Q.cast(1, Sqlite.Type.double()) })
Q.unionAll(one, double)
// @ts-expect-error SQLite has no tag to tell a boolean from a number in a compound row.
Q.unionAll(double, Q.select({ x: Q.literal(true) }))
// @ts-expect-error Numeric normalization cannot accept arbitrary text.
Q.unionAll(Q.select({ x: Q.literal("free text") }), double)

const entries = Table.make("entries", {
  code: Column.uuid(), name: Column.text(), key: Column.int(), data: Column.json(Schema.Number)
})
const names = Q.select({ item: entries.name }).pipe(Q.from(entries))
const codes = Q.select({ item: entries.code }).pipe(Q.from(entries))
// @ts-expect-error UUID and text both decode to strings but do not unify.
Q.union(names, codes)
const plain = Q.select({ item: { $present: Q.isNotNull(entries.key), key: entries.key } }).pipe(Q.from(entries))
const optional = Q.select({ item: Selection.optional(entries.key, { key: entries.key }) }).pipe(Q.from(entries))
// @ts-expect-error The control column does not represent application data.
Q.unionAll(plain, optional)

const pg = Pg.Renderer.make()
const documents = Q.select({ item: entries.data }).pipe(Q.from(entries))
pg.render(Q.unionAll(documents, documents))
Sqlite.Renderer.make().render(Q.union(documents, documents))
// @ts-expect-error UNION de-duplicates; PostgreSQL json has no equality.
pg.render(Q.union(documents, documents))
// @ts-expect-error INTERSECT ALL compares rows even when retaining duplicates.
pg.render(Q.intersectAll(documents, documents))
// @ts-expect-error EXCEPT compares rows even though it preserves only the left result.
pg.render(Q.except(documents, documents))

const big = Q.select({ x: Q.cast(2, Pg.Type.int8()) })
const float = Q.select({ x: Q.cast(null, Pg.Type.float8()) })
const promoted = Q.unionAll(big, float)
const projected = Q.select({ x: Q.scalar(promoted) })
type Numeric = Assert<Equal<Q.ResultRow<typeof promoted>["x"], number | null>>
type ScalarNumeric = Assert<Equal<Q.ResultRow<typeof projected>["x"], number | null>>
const single = Q.unionAll(big, float.pipe(Q.limit(0)))
const coalesced = Q.select({ x: Q.coalesce(Q.scalar(single), Q.cast(1, Pg.Type.float8())) })
type Coalesced = Assert<Equal<Q.ResultRow<typeof coalesced>["x"], number>>
const derived = promoted.pipe(Q.with("rows"))
type EffectiveType = Assert<Equal<typeof derived.x[typeof Scalar.TypeId]["dbType"]["kind"], "float8">>
type DerivedType = Assert<Equal<Q.ResultRow<typeof projected>, Q.ResultRow<typeof promoted>>>

const empty = one.pipe(Q.limit(0))
const all = Q.unionAll(one, empty)
const none = Q.intersect(empty, two)
const repeated = Q.unionAll(all, all)
type Min = Assert<Equal<Q.RowCount<typeof all>, 1>>
type Zero = Assert<Equal<Q.RowCount<typeof none>, 0>>
type Many = Assert<Equal<Q.RowCount<typeof repeated>, "many">>
Checked.strictScalar(all)
Checked.strictScalar(intersection)
// @ts-expect-error UNION ALL can return both inputs.
Checked.strictScalar(repeated)

const transported = Table.make("transported", {
  n: Column.text().pipe(Column.schema(Schema.NumberFromString)), label: Column.text()
})
const numeric = Q.select({ tag: Q.literal("numeric"), x: transported.n }).pipe(Q.from(transported))
const string = Q.select({ x: transported.label, tag: Q.literal("string") }).pipe(Q.from(transported))
const tagged = Q.unionAll(numeric, string)
const taggedSource = tagged.pipe(Q.as("tagged"))
const taggedRead = Q.select({ ...taggedSource.columns }).pipe(Q.from(taggedSource))
type TaggedRow = Q.ResultRow<typeof tagged>
type Tagged = Assert<Equal<TaggedRow,
  { readonly tag: "numeric"; readonly x: number } | { readonly tag: "string"; readonly x: string }>>
type TaggedRebound = Assert<Equal<Q.ResultRow<typeof taggedRead>, TaggedRow>>
// @ts-expect-error A numeric-looking string remains a string on this branch.
const wrongDecoder: Q.ResultRow<typeof taggedRead> = { tag: "string", x: 42 }
