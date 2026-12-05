import * as Schema from "effect/Schema"
import { Column, Json, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

type Assert<T extends true> = T
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false

const left = { nested: { left: 1, shared: "old" }, items: [1], removed: "value" } as const
const right = { nested: { right: 2, shared: "new" }, items: [2], removed: null } as const

const postgres = Pg.Json.merge(left, right)
type ShallowNested = Assert<Equal<Scalar.RuntimeOf<typeof postgres>["nested"], typeof right.nested>>
type ReplacedArray = Assert<Equal<Scalar.RuntimeOf<typeof postgres>["items"], readonly [2]>>
type RetainedNull = Assert<Equal<Scalar.RuntimeOf<typeof postgres>["removed"], null>>

const mysql = My.Json.merge(left, right)
const nestedLeft = mysql.nested.left
const nestedRight = mysql.nested.right
const nestedShared = mysql.nested.shared
type RecursivelyPreservedLeft = Assert<Equal<Scalar.RuntimeOf<typeof nestedLeft>, 1>>
type RecursivelyPreservedRight = Assert<Equal<Scalar.RuntimeOf<typeof nestedRight>, 2>>
type ConcatenatedValues = Assert<Equal<Scalar.RuntimeOf<typeof nestedShared>, readonly ["old", "new"]>>
type PreservedArray = Assert<Equal<Scalar.RuntimeOf<typeof mysql>["items"], readonly [1, 2]>>
type PreservedNull = Assert<Equal<Scalar.RuntimeOf<typeof mysql>["removed"], readonly ["value", null]>>

const sqlite = Sq.Json.merge(left, right)
const patchedNestedLeft = sqlite.nested.left
const patchedNestedRight = sqlite.nested.right
type PatchedLeft = Assert<Equal<Scalar.RuntimeOf<typeof patchedNestedLeft>, 1>>
type PatchedRight = Assert<Equal<Scalar.RuntimeOf<typeof patchedNestedRight>, 2>>
type PatchedArray = Assert<Equal<Scalar.RuntimeOf<typeof sqlite>["items"], readonly [2]>>
// @ts-expect-error an explicit null in a SQLite object patch deletes the key
sqlite.removed

const docs = Table.make("typed_merge", {
  value: Column.json(Schema.Struct({ count: Schema.NumberFromString })).pipe(Column.nullable),
  text: Column.text()
})
const merged = Sq.Json.concat(docs.value, { marker: true })
const plan = Query.select({ merged }).pipe(Query.from(docs))
type SqlNull = Assert<Equal<Extract<Query.ResultRow<typeof plan>["merged"], null>, null>>
type EncodedCount = Assert<Equal<NonNullable<Query.ResultRow<typeof plan>["merged"]>["count"], string>>
// @ts-expect-error dialect-specific plans cannot be rendered with another dialect
Pg.Renderer.make().render(plan)
// @ts-expect-error merge retains dependencies from its operands
Sq.Renderer.make().render(Query.select({ merged }))
// @ts-expect-error a native JSON expression cannot cross dialects
My.Json.concat(postgres, {})
// @ts-expect-error convert a SQL string explicitly with Json.toJson
Pg.Jsonb.merge(docs.text, {})
// @ts-expect-error portable JSON helpers have no engine-dependent merge contract
Json.merge
// @ts-expect-error portable JSON helpers have no engine-dependent concat contract
Json.concat

const pgArray = Pg.Jsonb.concat(null, [1])
type WidenToArray = Assert<Equal<Scalar.RuntimeOf<typeof pgArray>, readonly [null, 1]>>
const sqliteScalar = Sq.Json.concat([1], false)
type RightScalar = Assert<Equal<Scalar.RuntimeOf<typeof sqliteScalar>, false>>
const optionalPatch: { readonly a?: null | 2; readonly b?: { readonly remove: null } } = {}
const patched = Sq.Json.merge({ a: 1 }, optionalPatch)
type KnownOrRemoved = Assert<Equal<Scalar.RuntimeOf<typeof patched>["a"], 1 | 2 | undefined>>
const preserved = Pg.Json.merge({ a: 1 }, optionalPatch)
type KnownOrOverwritten = Assert<Equal<Scalar.RuntimeOf<typeof preserved>["a"], 1 | 2 | null>>

const patchedToJsonNull = Sq.Json.merge({ value: true }, null)
type JsonNullRuntime = Assert<Equal<Scalar.RuntimeOf<typeof patchedToJsonNull>, null>>
const jsonNullQuery = Query.select({ patchedToJsonNull })
type JsonNullResult = Assert<Equal<Query.ResultRow<typeof jsonNullQuery>["patchedToJsonNull"], null>>
