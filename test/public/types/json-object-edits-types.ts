import * as Schema from "effect/Schema"
import { Column, Json, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const note = Schema.Struct({ note: Schema.optionalKey(Schema.String) })
const pair = Schema.Struct({ a: Schema.String, b: Schema.String })
const docs = Table.make("json_edits", {
  item: Column.json(note),
  pair: Column.json(pair),
  dict: Column.json(Schema.Record(Schema.String, Schema.String)),
  tuple: Column.json(Schema.Tuple([Schema.String, Schema.Boolean])),
  pg: Pg.Column.jsonb(pair),
  nested: Pg.Column.jsonb(Schema.Struct({
    optional: Schema.optionalKey(note),
    child: Schema.Struct({ note: Schema.optionalKey(Schema.String), label: Schema.NullOr(Schema.String) })
  }))
})

const inserted = Json.insert(docs.item, Json.key("note"), 42)
const noteRow = Query.select({ item: inserted }).pipe(Query.from(docs))
const missingNote: Query.ResultRow<typeof noteRow> = { item: { note: 42 } }
const presentNote: Query.ResultRow<typeof noteRow> = { item: { note: "kept" } }
// @ts-expect-error Insert creates the optional key if absent.
const stillMissing: Scalar.RuntimeOf<typeof inserted> = {}
// @ts-expect-error An absent note would store a number.
Query.update(docs, { item: inserted })
const newNote = Json.insert(docs.item, Json.key("note"), "new")
Query.update(docs, { item: newNote })
const unchanged = Json.insert(docs.pair, Json.key("a"), 42)
Query.update(docs, { pair: unchanged })

const recordInsert = Json.insert(docs.dict, Json.key("note"), 42)
const missingEntry: Scalar.RuntimeOf<typeof recordInsert> = { note: 42, other: "kept" }
const presentEntry: Scalar.RuntimeOf<typeof recordInsert> = { note: "kept" }
// @ts-expect-error A record does not guarantee the entry already exists.
Query.update(docs, { dict: recordInsert })
const recordSet = Json.set(docs.dict, Json.key("note"), 42)
// @ts-expect-error The string index cannot conceal a number-valued key.
Query.update(docs, { dict: recordSet })
const readInserted = Json.get(recordInsert, Json.key("note"))
// @ts-expect-error An inserted literal key is present for both input states.
const missingInserted: Scalar.RuntimeOf<typeof readInserted> = null
const newEntry = Json.insert(docs.dict, Json.key("note"), "new")
Query.update(docs, { dict: newEntry })

const records = Table.make("open_docs", {
  data: Column.json(Schema.StructWithRest(
    Schema.Struct({ name: Schema.Literal("fixed") }),
    [Schema.Record(Schema.String, Schema.String)]
  ))
})
const known = Json.insert(records.data, Json.key("name"), 42)
Query.update(records, { data: known })
const altered = Json.insert(records.data, Json.key("other"), 42)
const fixedSibling: Scalar.RuntimeOf<typeof altered> = { name: "fixed", other: 42 }
// @ts-expect-error Widening the index does not weaken explicit siblings.
const wrongSibling: Scalar.RuntimeOf<typeof altered> = { name: "wrong", other: 42 }

declare const key: "a" | "b"
const changed = Json.set(docs.pair, Json.key(key), 1)
const selected = Query.select({ changed }).pipe(Query.from(docs))
const first: Query.ResultRow<typeof selected> = { changed: { a: 1, b: "kept" } }
const last: Scalar.RuntimeOf<typeof changed> = { a: "kept", b: 1 }
// @ts-expect-error A single edit cannot replace both fields.
const both: Scalar.RuntimeOf<typeof changed> = { a: 1, b: 1 }
// @ts-expect-error Neither outcome fits the original pair.
Query.update(docs, { pair: changed })
const replace = docs.pair.pipe(Json.replace(Json.focus().key(key), 1))
const replaced: Scalar.RuntimeOf<typeof replace> = { a: 1, b: "kept" }

const oneAdded = Json.insert(Json.toJson({}), Json.key(key), 42)
const addedA: Scalar.RuntimeOf<typeof oneAdded> = { a: 42 }
const addedB: Scalar.RuntimeOf<typeof oneAdded> = { b: 42 }
// @ts-expect-error One of the two absent fields is inserted.
const addedNeither: Scalar.RuntimeOf<typeof oneAdded> = {}

const deleted = Pg.Jsonb.delete_(docs.pg, Pg.Jsonb.key(key))
const removed = Pg.Jsonb.remove(docs.pg, Pg.Jsonb.focus().key(key))
const piped = Json.remove(docs.pair.pipe(Json.key(key)))
const keptA: Scalar.RuntimeOf<typeof deleted> = { a: "kept" }
const keptB: Scalar.RuntimeOf<typeof removed> = { b: "kept" }
// @ts-expect-error A single delete retains the other field.
const deletedBoth: Scalar.RuntimeOf<typeof deleted> = {}
// @ts-expect-error A focused remove retains the other field.
const removedBoth: Scalar.RuntimeOf<typeof removed> = {}
// @ts-expect-error A piped remove retains the other field.
const pipedBoth: Scalar.RuntimeOf<typeof piped> = {}

declare const index: 0 | 1
const tuple = Json.set(docs.tuple, Json.index(index), 1)
const left: Scalar.RuntimeOf<typeof tuple> = [1, true]
const right: Scalar.RuntimeOf<typeof tuple> = ["kept", 1]
// @ts-expect-error A single edit cannot replace both tuple positions.
const bothPositions: Scalar.RuntimeOf<typeof tuple> = [1, 1]
const removedTuple = Json.delete_(docs.tuple.pipe(Json.index(index)))
const removeLeft: Scalar.RuntimeOf<typeof removedTuple> = [true]
const removeRight: Scalar.RuntimeOf<typeof removedTuple> = ["kept"]
// @ts-expect-error Only one tuple element is removed.
const removeBoth: Scalar.RuntimeOf<typeof removedTuple> = []
const addedTuple = Json.insert(docs.tuple, Json.index(index), 1)
const insertLeft: Scalar.RuntimeOf<typeof addedTuple> = [1, "kept", true]
const insertRight: Scalar.RuntimeOf<typeof addedTuple> = ["kept", 1, true]
// @ts-expect-error Insertion does not duplicate a single value.
const insertBoth: Scalar.RuntimeOf<typeof addedTuple> = [1, "kept", 1, true]

declare const dynamic: string
const dynamicSet = Json.set(docs.pair, Json.key(dynamic), 1)
const dynamicRow = Query.select({ value: dynamicSet }).pipe(Query.from(docs))
declare const row: Query.ResultRow<typeof dynamicRow>
// @ts-expect-error A dynamic key cannot overwrite all original strings.
const lost: Readonly<Record<string, number>> | null = row.value
const sibling: Scalar.RuntimeOf<typeof dynamicSet> = { a: 1, b: "kept" }
const extra: Scalar.RuntimeOf<typeof dynamicSet> = { a: "kept", b: "kept", x: 1 }
// @ts-expect-error Set never removes the existing fields.
const noFields: Scalar.RuntimeOf<typeof dynamicSet> = {}
const readDynamic = Json.get(dynamicSet, Json.key("x"))
const mayBeMissing: Scalar.RuntimeOf<typeof readDynamic> = null
const dynamicInsert = Json.insert(docs.item, Json.key(dynamic), 42)
const optionalInsert: Scalar.RuntimeOf<typeof dynamicInsert> = { note: 42 }
// @ts-expect-error The dynamic key could equal the optional note.
Query.update(docs, { item: dynamicInsert })
const dynamicDelete = Json.delete_(docs.pair.pipe(Json.key(dynamic)))
// @ts-expect-error A surviving field keeps the original value type.
const lostDelete: Scalar.RuntimeOf<typeof dynamicDelete> = { a: 42 }
const dynamicPresent = Json.insert(docs.pair, Json.key(dynamic), 42)
const requiredKeys: Scalar.RuntimeOf<typeof dynamicPresent> = { a: "one", b: "two", other: 42 }
// @ts-expect-error Insertion leaves an existing required property untouched.
const replacedRequired: Scalar.RuntimeOf<typeof dynamicPresent> = { a: 42, b: "two" }
Query.update(docs, { pair: dynamicPresent })
const dynamicRecord = Json.insert(docs.dict, Json.key(dynamic), 42)
// @ts-expect-error A new record entry can contain a number.
Query.update(docs, { dict: dynamicRecord })
const recordDelete = Json.remove(docs.dict.pipe(Json.key(dynamic)))
Query.update(docs, { dict: recordDelete })

const branded = Schema.String.pipe(Schema.brand("Key")).make("a")
const brandedDelete = Json.delete_(docs.pair.pipe(Json.key(branded)))
const brandedSurvivor: Scalar.RuntimeOf<typeof brandedDelete> = { b: "kept" }
declare const custom: string & { readonly __brand: "Key" }
const structuralDelete = Json.delete_(docs.pair.pipe(Json.key(custom)))
const structuralSurvivor: Scalar.RuntimeOf<typeof structuralDelete> = { a: "kept" }
const brandedLiteral = Schema.Literal("b").pipe(Schema.brand("Key")).make("b")
const brandedSet = Json.set(docs.pair, Json.key(brandedLiteral), 42)
const explicit: Scalar.RuntimeOf<typeof brandedSet> = { a: "kept", b: 42 }
// @ts-expect-error A branded literal names a single, known field.
const wrongTarget: Scalar.RuntimeOf<typeof brandedSet> = { a: 42, b: "kept" }

const patterned = Table.make("json_pattern", {
  dict: Column.json(Schema.Record(Schema.TemplateLiteral(["entry-", Schema.String]), Schema.String)),
  item: Column.json(Schema.Struct({ "entry-a": Schema.String, other: Schema.Boolean }))
})
declare const prefix: `entry-${string}`
const matching = Json.insert(patterned.dict, Json.key("entry-a"), 42)
const matchingRecord: Scalar.RuntimeOf<typeof matching> = { "entry-a": "kept" }
// @ts-expect-error Matching record keys may be absent.
Query.update(patterned, { dict: matching })
const different = Json.insert(patterned.dict, Json.key("other"), 42)
const other: Scalar.RuntimeOf<typeof different> = { "entry-a": "kept", other: 42 }
// @ts-expect-error Outside the record pattern, no old value is declared.
const otherOld: Scalar.RuntimeOf<typeof different> = { other: "unknown" }
Query.update(patterned, { dict: different })
const setPattern = Json.set(patterned.item, Json.key(prefix), 42)
const preserved: Scalar.RuntimeOf<typeof setPattern> = { "entry-a": "kept", other: true, "entry-b": 42 }
const replacedPattern: Scalar.RuntimeOf<typeof setPattern> = { "entry-a": 42, other: true }
// @ts-expect-error A template key cannot change an unrelated sibling.
const unrelated: Scalar.RuntimeOf<typeof setPattern> = { "entry-a": "kept", other: 42 }
const removePattern = Json.delete_(patterned.item.pipe(Json.key(prefix)))
const deletedPattern: Scalar.RuntimeOf<typeof removePattern> = { other: true }
// @ts-expect-error A template key cannot delete an unrelated sibling.
const unrelatedDelete: Scalar.RuntimeOf<typeof removePattern> = {}

const stripped = Pg.Jsonb.stripNulls(docs.nested)
const stripRow = Query.select({ stripped }).pipe(Query.from(docs))
const omitted: Query.ResultRow<typeof stripRow> = { stripped: { child: {} } }
const partial: Scalar.RuntimeOf<typeof stripped> = { optional: {}, child: { label: "kept" } }
// @ts-expect-error Required parents remain required.
const lostParent: Scalar.RuntimeOf<typeof stripped> = {}
