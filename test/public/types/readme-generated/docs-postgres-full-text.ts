// Generated from docs/postgres-full-text.md.
import { Column, Index, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Search from "effect-qb/postgres/full-text"

const books = Table.make("books", {
  id: Column.int().pipe(Column.primaryKey),
  title: Column.text(),
  terms: Search.vectorColumn().pipe(Column.generated(
    Search.toVector("english", Query.column("title", Type.text()))
  ))
}).pipe(Index.make(t => t.terms).pipe(Pg.Index.using("gin")))

const search = (input: string) => {
  const query = Search.webSearchQuery("english", input)
  const score = Search.rank(books.terms, query)
  return Query.select({ id: books.id, title: books.title, score }).pipe(
    Query.from(books),
    Query.where(Search.matches(books.terms, query)),
    Query.orderBy(score, "desc"),
    Query.orderBy(books.id),
    Query.limit(10)
  )
}

const { sql, params } = Pg.Renderer.make().render(search('"red cat" -bird'))

export {}
