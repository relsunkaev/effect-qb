import { Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Text from "effect-qb/postgres/full-text"
import * as Hstore from "effect-qb/postgres/hstore"
import * as Tree from "effect-qb/postgres/ltree"
import * as Gis from "effect-qb/postgres/postgis"
import * as Vector from "effect-qb/postgres/vector"

const schema = "packed_search"
const tags = Hstore.make(schema)
const path = Tree.make(schema)
export const { geography } = Gis.make(schema)
const vector = Vector.make(schema)

export const places = Pg.Schema.make(schema).table("places", {
  title: Column.text(),
  category: path.column(),
  labels: tags.column(),
  embedding: vector.column(3),
  position: geography.column()
})

export const search = (term: string) => {
  const query = Text.webSearchQuery("english", term)
  const document = Text.toVector("english", places.title)
  const distance = vector.l2Distance(places.embedding, [1, 0, 0])
  return Query.select({
    title: places.title,
    label: tags.get(places.labels, "en"),
    category: places.category,
    embedding: places.embedding,
    distance,
    score: Text.rank(document, query)
  }).pipe(
    Query.from(places),
    Query.where(Text.matches(document, query)),
    Query.where(path.descendantOf(places.category, "Food")),
    Query.where(geography.dWithin(places.position, geography.point(-71, 42), 500)),
    Query.orderBy(distance)
  )
}
