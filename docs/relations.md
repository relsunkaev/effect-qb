# Reusing a relationship in joins and filters

Import `effect-qb/relations` to define how two tables match. Use a join to
select columns from both tables. Use a relationship predicate to filter parent
rows without repeating each parent for every matching child.

```ts
import { Column, Query, Table } from "effect-qb"
import * as Relation from "effect-qb/relations"

const authors = Table.make("authors", { id: Column.int().pipe(Column.primaryKey) })
const articles = Table.make("articles", {
  authorId: Column.int(),
  title: Column.text(),
  score: Column.int().pipe(Column.nullable)
})

const on = Query.eq(authors.id, articles.authorId)
const byAuthor = Relation.many({ from: authors, to: articles, on })
const writtenBy = Relation.one({ from: articles, to: authors, on })

const withTitles = Query.select({ id: authors.id, title: articles.title }).pipe(
  Query.from(authors),
  Query.leftJoin(byAuthor.to, byAuthor.on)
)

const highlyRated = Query.select({ id: authors.id }).pipe(
  Query.from(authors),
  Query.where(Relation.exists(byAuthor, article => Query.gte(article.score, 90)))
)

const missingAuthor = Query.select({ title: articles.title }).pipe(
  Query.from(articles),
  Query.where(Relation.none(writtenBy))
)

const consistentlyRated = Query.select({ id: authors.id }).pipe(
  Query.from(authors),
  Query.where(Relation.exists(byAuthor)),
  Query.where(Relation.every(byAuthor, article => Query.gte(article.score, 90)))
)
```

The `one` and `many` labels describe how many rows you expect in the target.
Enforce uniqueness in the database. Both labels preserve normal join behavior,
including duplicate matches and the nullable title in the left join above.

## Matching rows

`on` must reference both tables and can combine multiple conditions with
`Query.and`. For a self-join, use `Table.alias` to give the target a different
name. Use the aliased table in both `to` and `on`. The outer query must bind
`from` under the same name as the definition.

The optional filter receives the target table and can also use columns of the
outer table. These predicates are ordinary SQL expressions and can appear in
selections as well as filters.

| Predicate | Result when rows match the relationship | Result with no related rows |
| --- | --- | --- |
| `exists(r, filter?)` | True if any row passes the filter | False |
| `none(r, filter?)` | True if no row passes the filter | True |
| `every(r, filter)` | True if every row passes the filter | True |

A row passes only when the predicate evaluates to SQL `TRUE`. Both `FALSE` and
`NULL` cause `every` to fail. The final example also requires `exists` so it
excludes authors who have never published.
