// Generated from docs/relations.md.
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

export {}
