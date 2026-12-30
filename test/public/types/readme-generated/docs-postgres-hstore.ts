// Generated from docs/postgres-hstore.md.
import { Column, Query, Table } from "effect-qb"
import * as Hstore from "effect-qb/postgres/hstore"

const hs = Hstore.make("extensions")
const products = Table.make("products", {
  id: Column.int().pipe(Column.primaryKey),
  labels: hs.column()
})

const insert = Query.insert(products, {
  id: 1, labels: { color: "blue", size: null }
})

const find = Query.select({
  id: products.id,
  size: hs.get(products.labels, "size"),
  hasSize: hs.hasKey(products.labels, "size")
}).pipe(
  Query.from(products),
  Query.where(hs.contains(products.labels, { color: "blue" }))
)

const update = Query.update(products, {
  labels: hs.remove(hs.merge(products.labels, { size: "L" }), "color")
}).pipe(Query.where(Query.eq(products.id, 1)))

export {}
