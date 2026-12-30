// Generated from docs/postgres-vector.md.
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Vector from "effect-qb/postgres/vector"

const vec = Vector.make("extensions")
const documents = Table.make("documents", {
  id: Column.int().pipe(Column.primaryKey),
  embedding: vec.column(3).pipe(Pg.Column.index({
    method: "hnsw",
    operatorClass: vec.operatorClass.cosine
  }))
})

const insert = Query.insert(documents, { id: 1, embedding: [1, 0, 0] })
const nearest = (target: readonly number[]) => {
  const distance = vec.cosineDistance(documents.embedding, target)
  return Query.select({ id: documents.id, distance }).pipe(
    Query.from(documents),
    Query.orderBy(distance),
    Query.limit(10)
  )
}
const query = nearest([1, 0, 0])
const { sql, params } = Pg.Renderer.make().render(query)
type Match = Query.ResultRow<typeof query>

export {}
