# Search and rank PostgreSQL documents

Import `effect-qb/postgres/full-text` for PostgreSQL's built-in text search.
No `CREATE EXTENSION` is required. This example stores an English search vector,
indexes it with GIN, and orders matching books by relevance.

```ts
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
```

Apply the table and its index through an `effect-db` migration. PostgreSQL
maintains the generated column when the title changes. For an ad hoc query
without a stored vector, use `Search.toVector("english", books.title)` in
place of `books.terms`. Use the same search configuration for documents and
queries. [PostgreSQL documents the indexing options.](https://www.postgresql.org/docs/16/textsearch-tables.html)

| Query constructor | Use it for |
| --- | --- |
| `plainQuery(config, text)` | All remaining words after parsing |
| `phraseQuery(config, text)` | Words in sequence |
| `webSearchQuery(config, text)` | Search box input with quotes, OR or exclusions |
| `toQuery(config, text)` | PostgreSQL search syntax such as `fox & brow:*`. Malformed syntax raises a database error. |

`matches` returns a boolean. `rank` and `rankCd` return numbers, with
`rankCd` accounting for proximity using word positions. SQL nulls propagate
through these operations. [See PostgreSQL's parsing and ranking guide.](https://www.postgresql.org/docs/16/textsearch-controls.html)

Use `vectorColumn()` for a `tsvector` and `queryColumn()` for a saved
`tsquery`. Both use PostgreSQL's serialized strings for inserts and results.
The database can normalize their spelling. The module keeps the native SQL
types in expressions and projects text when returning a row to the driver.
