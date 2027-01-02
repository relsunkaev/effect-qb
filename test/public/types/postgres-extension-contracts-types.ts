import { Column, Query as Q, Table, Type } from "effect-qb"
import * as Search from "effect-qb/postgres/full-text"
import * as Hstore from "effect-qb/postgres/hstore"
import * as Postgis from "effect-qb/postgres/postgis"
import * as Ltree from "effect-qb/postgres/ltree"

const tree = Ltree.make("extras")
const path = tree.path("Top.Fiction")
const pattern = tree.pattern("*.Fiction|Stories")
tree.matches(path, pattern)
tree.ancestorOf(tree.path(""), path)
tree.concat(path, tree.path("Books"))
declare const dynamic: string
tree.path(dynamic)
tree.pattern(dynamic)
// @ts-expect-error Wildcards belong to lquery.
tree.path("Top.*")
// @ts-expect-error Empty path labels are invalid.
tree.path("Top..Fiction")
// @ts-expect-error A pattern cannot end in an incomplete alternative.
tree.pattern("Top.Fiction|")
// @ts-expect-error The pattern is a typed lquery even if it is a plain label.
tree.depth(tree.pattern("Books"))
// @ts-expect-error A typed path is not a pattern.
tree.matches(path, tree.path("Books"))
// @ts-expect-error Preserve the installation schema.
Ltree.depth(path)

const hs = Hstore.make("extras")
Column.boolean().pipe(Column.generated(hs.hasKey(hs.fromEntries(["id", "1"]), "id")))
Column.int().pipe(Column.generated(Postgis.geometry.srid(Postgis.geometry.point(1, 2, 4326))))
const left = hs.fromEntries(["a", "old"], ["blank", null], ["empty", ""])
const right = hs.fromEntries(["a", "first"], ["a", "new"], ["other", "x"])
const merged = hs.merge(left, right)
const trimmed = hs.remove(merged, "other")
declare const unionKey: "a" | "b"
const open = hs.fromEntries([unionKey, "x"])
const values = Q.select({
  unknown: hs.get(open, "a"),
  current: hs.get(trimmed, "a"),
  missing: hs.get(trimmed, "other"),
  blank: hs.get(trimmed, "blank"),
  exists: hs.hasKey(trimmed, "blank"),
  gone: hs.hasKey(trimmed, "other"),
  empty: hs.get(left, "empty"),
  dynamic: hs.get(trimmed, dynamic),
  trimmed
})
declare const entries: Q.ResultRow<typeof values>
const current: "new" = entries.current
const absent: null = entries.missing
const blank: null = entries.blank
const empty: "" = entries.empty
const exists: true = entries.exists
const gone: false = entries.gone
const exact: { a: "new", blank: null, empty: "" } = entries.trimmed
// @ts-expect-error The deleted key is no longer present.
entries.trimmed.other
// @ts-expect-error A dynamic key could have no value.
const known: string = entries.dynamic
// @ts-expect-error A union key does not guarantee either property exists.
const guaranteed: string = entries.unknown
// @ts-expect-error The entries cannot contain arbitrary values.
hs.fromEntries(["a", 1])
const maps = Table.make("maps", { labels: hs.column() })
const unknownMap = Q.select({ value: hs.get(maps.labels, "a") }).pipe(Q.from(maps))
// @ts-expect-error An ordinary column has no guaranteed keys.
const always: string = ({} as Q.ResultRow<typeof unknownMap>).value
const positive: Q.ResultRow<typeof values> = {
  current: "new", missing: null, blank: null, empty: "", exists: true, gone: false,
  dynamic: null, unknown: null, trimmed: { a: "new", blank: null, empty: "" }
}
// @ts-expect-error The rightmost value wins and cannot be NULL.
const wrongValue: typeof entries.current = null
// @ts-expect-error A stored NULL is still a present entry.
const wrongMissing: typeof entries.exists = false

const english = Search.config("english")
const french = Search.config("french")
const documents = Table.make("documents", {
  title: Column.text(),
  terms: english.vectorColumn().pipe(Column.generated(english.toVector(Q.column("title", Type.text())))),
  saved: english.queryColumn().pipe(Column.nullable)
})
// @ts-expect-error A configured generated vector cannot use a different parser.
english.vectorColumn().pipe(Column.generated(french.toVector(Q.column("title", Type.text()))))
const parsed = english.plainQuery("cats")
const search = Q.select({
  terms: documents.terms,
  query: parsed,
  score: english.rank(documents.terms, parsed),
  other: english.rankCd(documents.terms, documents.saved),
  hit: english.matches(documents.terms, english.webSearchQuery("cats"))
}).pipe(Q.from(documents))
declare const searchResult: Q.ResultRow<typeof search>
const text: Search.Serialized<"tsvector", "english"> = searchResult.terms
const score: number = searchResult.score
const maybe: number | null = searchResult.other
const query: Search.Serialized<"tsquery", "english"> = searchResult.query
// @ts-expect-error Serialized vector contents are not a document.
english.toVector(searchResult.terms)
// @ts-expect-error Binding a stored value as a text literal does not make it a document.
english.toVector(Q.literal(searchResult.terms))
// @ts-expect-error Serialized queries are not search-box text.
english.plainQuery(query)
// @ts-expect-error A plain document is not a stored vector.
const bad: typeof text = "the old cat"
const other = french.phraseQuery("chats")
// @ts-expect-error Query parsing and indexing must agree.
english.matches(documents.terms, other)
// @ts-expect-error A configured ranker cannot combine two configurations.
french.rank(documents.terms, other)
// @ts-expect-error Cover-density ranking checks the same invariant.
english.rankCd(english.toVector("cats"), other)
// @ts-expect-error Unknown configuration. Use an unscoped search for a deliberate mismatch.
english.rank(Search.toVector("simple", "cats"), parsed)
// @ts-expect-error Empty names cannot identify a configuration.
Search.config("")
Search.matches(documents.terms, other)
Search.rank(english.toVector("cats"), other)
const ref = search.pipe(Q.as("search"))
english.matches(ref.terms, ref.query)

const { geometry, geography } = Postgis.strict("extras")
const origin = geometry.point(0, 0, 4326)
const projected = geometry.transform(origin, 3857)
const globe = geography.fromGeometry(origin)
const places = Table.make("places", {
  location: geometry.column({ srid: 4326, subtype: "Point", dimensions: "XYZ" }),
  route: geometry.column({ srid: 4326, subtype: "LineString", dimensions: "XYM" }).pipe(Column.nullable),
  untyped: geometry.column()
})
const route = geometry.transform(places.route, 3857)
const row = Q.select({
  source: geometry.srid(origin),
  stored: geometry.srid(places.location),
  projected: geometry.srid(projected),
  nullable: geometry.srid(route),
  globe: geography.srid(globe),
  projectedRoute: route,
  untyped: geometry.srid(places.untyped),
  hit: geometry.intersects(origin, places.route),
  delta: geometry.distance(places.untyped, projected)
}).pipe(Q.from(places))
declare const point: Q.ResultRow<typeof row>
const knownPoint: 4326 = point.source
const knownColumn: 4326 = point.stored
const knownProjected: 3857 = point.projected
const nullable: 3857 | null = point.nullable
const knownGlobe: 4326 = point.globe
const target: typeof point.projected = 3857
const nullableTarget: typeof point.nullable = null
const refs = row.pipe(Q.as("routes"))
declare const routeRef: Postgis.ReferenceOf<typeof refs.projectedRoute>
const shape: "LineString" = routeRef.subtype
const axes: "XYM" = routeRef.dimensions
declare const coordinateSystem: number
geometry.intersects(projected, geometry.point(0, 0, coordinateSystem))
geography.distance(globe, geography.point(-180, 90))
// @ts-expect-error A transformed point has the target SRID.
const wrongSrid: typeof point.projected = 4326
// @ts-expect-error Unconstrained geometry can have any reference.
const guessed: 4326 = point.untyped
// @ts-expect-error Distance would mix degrees and meters.
geometry.distance(origin, projected)
// @ts-expect-error The stored reference and target SRID disagree.
geometry.dWithin(projected, places.location, 10)
// @ts-expect-error The reference survives nullable columns and derived tables.
geometry.contains(origin, refs.projectedRoute)
// @ts-expect-error Intersections also require the same reference.
geometry.intersects(places.location, projected)
// @ts-expect-error The strict API still distinguishes geometry and geography.
geography.distance(globe, origin)
// @ts-expect-error WGS84 bounds apply in strict mode.
geography.point(-181, 0)
// @ts-expect-error An unspecified typmod cannot enforce a known SRID.
geometry.column({ srid: 0, subtype: "Point", dimensions: "XY" })
// @ts-expect-error A spatial type modifier cannot contain a fractional SRID.
geometry.column({ srid: 42.5, subtype: "Point", dimensions: "XY" })
// @ts-expect-error A point cannot have a negative SRID.
geometry.point(0, 0, -1)
// @ts-expect-error Transform accepts the same bounded range.
geometry.transform(origin, 1000000)
