import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import * as Relation from "effect-qb/relations"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const authors = Table.make("authors", { id: Column.int() })
const posts = Table.make("posts", {
  id: Column.int(), author: Column.int(), title: Column.text(), score: Column.int().pipe(Column.nullable)
})
const other = Table.make("other", { id: Column.int() })
const a = Table.alias(authors, "a")
const p = Table.alias(posts, "p")
const on = Query.eq(a.id, p.author)
export const articles = Relation.many({ from: a, to: p, on })
export const author = Relation.one({ from: p, to: a, on })
type Kind = Expect<Equal<typeof articles.kind, "many">>
type On = Expect<Equal<typeof author.on, typeof on>>
export const read = Query.select({
  id: a.id,
  any: Relation.exists(articles),
  none: Relation.none(articles, row => Query.eq(row.score, 5)),
  all: Relation.every(articles, row => Query.gt(row.score, 0))
}).pipe(Query.from(a))
type Read = Expect<Equal<Query.ResultRow<typeof read>, {
  readonly id: number; readonly any: boolean; readonly none: boolean; readonly all: boolean
}>>
Pg.Renderer.make().render(read)
My.Renderer.make().render(read)
Sq.Renderer.make().render(read)
const joined = Query.select({ author: author.to.id, title: p.title }).pipe(
  Query.from(p), Query.leftJoin(author.to, author.on)
)
type Joined = Expect<Equal<Query.ResultRow<typeof joined>, { readonly author: number | null; readonly title: string }>>
const published = Query.select({ id: a.id }).pipe(
  Query.from(a), Query.where(Relation.exists(articles, row => Query.regexMatch(row.title, "SQL")))
)
Pg.Renderer.make().render(published)
// @ts-expect-error A regex filter keeps its engine requirement.
Sq.Renderer.make().render(published)

const unbound = Query.select({ hasAuthor: Relation.exists(author) }).pipe(Query.from(posts))
// @ts-expect-error The parent alias must be bound, even when another instance of the same table is in scope.
Pg.Renderer.make().render(unbound)
// @ts-expect-error Aliasing one side is required for self-joins.
Relation.many({ from: posts, to: posts, on: Query.eq(posts.id, posts.author) })
// @ts-expect-error The predicate must reference both endpoints.
Relation.one({ from: p, to: a, on: Query.eq(p.id, p.author) })
// @ts-expect-error The unaliased table is outside this relation.
Relation.many({ from: a, to: p, on: Query.eq(a.id, posts.author) })
// @ts-expect-error The same alias on a different table cannot stand in for the target.
Relation.one({ from: p, to: a, on: Query.eq(p.author, Table.alias(other, "a").id) })
// @ts-expect-error A numeric column isn't a predicate.
Relation.none(articles, row => row.id)
// @ts-expect-error A filter cannot bind an unrelated table.
Relation.exists(articles, row => Query.eq(row.id, other.id))
// @ts-expect-error The filter must be scalar.
Relation.every(articles, row => Query.gt(Query.count(row.id), 0))
// @ts-expect-error Universal quantification requires a filter.
Relation.every(articles)

const byTitle = Statement.make({ title: p.title }, ({ title }) =>
  Query.select({ id: a.id }).pipe(
    Query.from(a), Query.where(Relation.exists(articles, row => Query.eq(row.title, title)))
  ))
Pg.Compiler.compile(byTitle).bind({ title: "example" })
// @ts-expect-error The related table's filter still requires a bound statement.
Pg.Renderer.make().render(byTitle.plan)

const disconnected = { ...articles, on: Query.eq(p.author, 1) }
// @ts-expect-error Replacing on must not remove the outer reference.
Relation.exists(disconnected)
// @ts-expect-error A plain object needs the same correlation as a declared relation.
Relation.none({ kind: "many", from: a, to: p, on: disconnected.on })
// @ts-expect-error A filter that references both endpoints cannot repair an invalid link.
Relation.every(disconnected, row => Query.eq(row.author, a.id))
