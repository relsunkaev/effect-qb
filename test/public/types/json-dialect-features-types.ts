import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { jsonScenarios } from "../conformance/json.js"

const docs = Table.make("json_features", {
  data: Column.json(Schema.Array(Schema.String)),
  item: Column.json(Schema.Struct({ count: Schema.Number })),
  scalar: Column.json(Schema.String),
  opaque: Column.json(Schema.Unknown)
})
const sq = Sq.Renderer.make()
const pg = Pg.Renderer.make()
const my = My.Renderer.make()

const direct = Json.insert(docs.data, Json.index(0), "hi")
const focused = Json.insert(docs.data, Json.focus().index(-1), "hi")
const piped = docs.data.pipe(Json.index(0), Json.insert("hi", { insertAfter: true }))
const property = Json.insert(docs.data[0]!, "hi")
const wildcard = docs.data.pipe(Json.wildcard())
const sliced = docs.data.pipe(Json.slice(-3, -1))
const descent = docs.item.pipe(Json.descend(), Json.key("count"))
const selected = Query.select({ direct }).pipe(Query.from(docs))

const length = Query.select({ n: Json.length(docs.scalar), native: My.Json.length(docs.scalar) }).pipe(Query.from(docs))
declare const lengthRow: Query.ResultRow<typeof length>
const promised: null = lengthRow.n
const native: number = lengthRow.native
const unknownLength = Query.select({ n: Json.length(docs.opaque) }).pipe(Query.from(docs))
const possibleArray: Query.ResultRow<typeof unknownLength> = { n: 1 }
const possibleScalar: Query.ResultRow<typeof unknownLength> = { n: null }
const nullLengths = Query.select({
  sql: My.Json.length(Json.toJson(null)),
  stored: My.Json.length(Json.get(Json.toJson({ note: null }), Json.key("note")))
})
const nullRow: Query.ResultRow<typeof nullLengths> = { sql: null, stored: 1 }
my.render(length)
const portableLength = Json.length(docs.scalar)
const mysqlLength = My.Json.length(docs.scalar)
const lengths = Query.select({ portableLength, mysqlLength, count: Query.count(docs.scalar) }).pipe(Query.from(docs))
my.render(lengths.pipe(Query.groupBy(portableLength, mysqlLength)))
// @ts-expect-error Grouping by portable length leaves the native length ungrouped.
my.render(lengths.pipe(Query.groupBy(portableLength)))
// @ts-expect-error Grouping by native length leaves the portable length ungrouped.
my.render(lengths.pipe(Query.groupBy(mysqlLength)))
pg.render(selected)
my.render(Query.select({ focused }).pipe(Query.from(docs)))

// @ts-expect-error SQLite lacks positional array insertion.
sq.render(selected)
// @ts-expect-error A reusable focus still inserts at an array index.
sq.render(Query.select({ focused }).pipe(Query.from(docs)))
// @ts-expect-error insertAfter requires native positional insertion.
sq.render(Query.select({ piped }).pipe(Query.from(docs)))
// @ts-expect-error Property access retains the terminal index.
sq.render(Query.select({ property }).pipe(Query.from(docs)))
// @ts-expect-error The unsupported edit is nested in another expression.
sq.render(Query.select({ value: Json.length(direct) }).pipe(Query.from(docs)))
// @ts-expect-error Writes carry array insertion requirements.
sq.render(Query.update(docs, { data: direct }))
// @ts-expect-error An executor checks requirements too.
Sq.Executor.make().execute(selected)
// @ts-expect-error SQLite does not support wildcard paths.
sq.render(Query.select({ wildcard }).pipe(Query.from(docs)))
// @ts-expect-error SQLite does not support slices.
sq.render(Query.select({ sliced }).pipe(Query.from(docs)))
// @ts-expect-error SQLite does not support recursive descent.
sq.render(Query.select({ descent }).pipe(Query.from(docs)))
// @ts-expect-error Path predicates retain wildcard requirements.
sq.render(Query.select({ any: Json.pathExists(wildcard) }).pipe(Query.from(docs)))
const contains = Json.contains(docs.item, { count: 1 })
const containing = Query.select({ contains }).pipe(Query.from(docs))
pg.render(containing)
my.render(containing)
// @ts-expect-error SQLite lacks JSON containment
sq.render(containing)
const directWildcard = Json.access(docs.data, Json.wildcard())
// @ts-expect-error Direct traversal also carries the wildcard.
sq.render(Query.select({ directWildcard }).pipe(Query.from(docs)))
const directSlice = Json.pathExists(docs.data, Json.slice(1, 3))
// @ts-expect-error Explicit predicate targets keep their path.
sq.render(Query.select({ directSlice }).pipe(Query.from(docs)))
const nestedEdit = Json.buildObject({ direct })
// @ts-expect-error A nested JSON constructor retains the unsupported insert.
sq.render(Query.select({ nestedEdit }).pipe(Query.from(docs)))
const nativeLength = Query.select({ n: My.Json.length(docs.scalar) }).pipe(Query.from(docs))
// @ts-expect-error Native scalar length must not be evaluated using the portable semantics.
pg.render(nativeLength)

// @ts-expect-error Fractional indices cannot address JSON arrays.
Json.index(1.5)
// @ts-expect-error Focuses use the same position rules.
Json.focus().index(-1.5)
// @ts-expect-error Slice bounds must be integers.
Json.slice(0.5, 2)
// @ts-expect-error A fractional end is invalid as well.
Json.slice(-2, -0.5)
// @ts-expect-error The PostgreSQL facade shares the index guard.
Pg.Jsonb.index(1.5)
// @ts-expect-error The PostgreSQL facade shares the slice guard.
Pg.Jsonb.slice(-1, 0.5)
declare const position: 0 | 1.5
// @ts-expect-error Each member of a literal union must be a valid position.
Json.index(position)
declare const input: number
Json.index(input)
Json.slice(input, input)
Json.focus().index(input)
Json.index(-1)
Json.slice(-4, -2)
Pg.Jsonb.index(-1)
Pg.Jsonb.slice(-4, -2)
Json.slice()
Json.slice(undefined, -2)

// @ts-expect-error JavaScript cannot represent this integer exactly.
Json.index(9007199254740992)
// @ts-expect-error No engine that supports a slice accepts this endpoint.
Json.slice(0, 4294967296)
// @ts-expect-error PostgreSQL positions must fit its signed integer argument.
Pg.Jsonb.index(2147483648)

const wide = Query.select({ value: Json.get(docs.data, Json.index(2147483648)) }).pipe(Query.from(docs))
my.render(wide)
sq.render(wide)
// @ts-expect-error PostgreSQL cannot bind this signed index.
pg.render(wide)
const descending = Query.select({ value: Json.get(docs.data, Json.slice(-1, -2)) }).pipe(Query.from(docs))
pg.render(descending)
// @ts-expect-error MySQL rejects reversed last-relative endpoints.
my.render(descending)
my.render(Query.select({ value: Json.get(docs.data, Json.slice(1, -1)) }).pipe(Query.from(docs)))

type Cases = typeof jsonScenarios
type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Missing = {
  [K in keyof Cases]: K extends Query.RequirementsOf<Cases[K]["plan"]>
    ? Equal<Query.DialectsOf<Cases[K]["plan"]>, Cases[K]["supported"][number]> extends true ? never : K
    : K
}[keyof Cases]
const allCasesAgree: Record<Missing, never> = {}
