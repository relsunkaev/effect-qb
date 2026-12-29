import { expect, test } from "bun:test"
import { Column, Query, Table } from "effect-qb"
import * as Relation from "effect-qb/relations"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const authors = Table.make("authors", { id: Column.int() })
const posts = Table.make("posts", { author: Column.int(), score: Column.int().pipe(Column.nullable) })
const p = Table.alias(posts, "article")
const articles = Relation.many({ from: authors, to: p, on: Query.eq(authors.id, p.author) })

test("forwarding a relation to an ordinary join preserves the alias and original predicate", () => {
  expect(articles.kind).toBe("many")
  expect(articles.to).toBe(p)
  const read = Query.select({ id: authors.id, score: articles.to.score }).pipe(
    Query.from(authors), Query.leftJoin(articles.to, articles.on)
  )
  expect(Pg.Renderer.make().render(read).sql).toBe(
    'select "authors"."id" as "id", "article"."score" as "score" from "authors" left join "posts" as "article" on ("authors"."id" = "article"."author")'
  )
})

test("a universal filter uses the dialect's null-safe comparison and keeps parameters bound", () => {
  const read = Query.select({ id: authors.id }).pipe(
    Query.from(authors), Query.where(Relation.every(articles, row => Query.gt(row.score, 42)))
  )
  const pg = Pg.Renderer.make().render(read)
  const my = My.Renderer.make().render(read)
  const sq = Sq.Renderer.make().render(read)
  expect(pg.sql).toContain('not exists (select null as "matched" from "posts" as "article"')
  expect(pg.sql).toContain('("article"."score" > $1) is distinct from true')
  expect(pg.params).toEqual([42])
  expect(my.sql).toContain("<=> true")
  expect(my.params).toEqual([42])
  expect(sq.sql).toContain("is distinct from")
  expect(sq.params).toEqual([42, 1])
})

test("the renderer still checks the outer source of a relation", () => {
  const missing = Query.select({ any: Relation.exists(articles) })
  expect(() => Pg.Renderer.make().render(unsafeAny(missing))).toThrow()
})

test("rejects invalid endpoints and predicates at the untyped boundary", () => {
  const untyped = unsafeAny(Relation)
  expect(() => untyped.one({ from: posts, to: posts, on: Query.eq(posts.score, posts.author) })).toThrow(/aliases/)
  expect(() => untyped.many({ from: authors, to: p, on: Query.eq(authors.id, 1) })).toThrow(/both tables/)
  expect(() => untyped.many({ from: authors, to: p, on: Query.eq(authors.id, posts.author) })).toThrow(/outside/)
  expect(() => untyped.exists(articles, () => posts.score)).toThrow(/Boolean/)
  expect(() => untyped.none(articles, () => Query.eq(posts.author, 0))).toThrow(/outside/)
  expect(() => untyped.every(articles, () => Query.gt(Query.count(p.score), 0))).toThrow(/scalar/)
  expect(() => untyped.every(articles)).toThrow(/requires a filter/)
  expect(() => untyped.exists(articles, () => undefined)).toThrow(/scalar/)
})

test("a self-join correlates the two aliases and a filter can refer to the outer table", () => {
  const employee = Table.make("employees", {
    id: Column.int(), managerId: Column.int().pipe(Column.nullable), salary: Column.int()
  })
  const manager = Table.alias(employee, "manager")
  const boss = Relation.one({ from: employee, to: manager, on: Query.eq(employee.managerId, manager.id) })
  const read = Query.select({ id: employee.id }).pipe(
    Query.from(employee), Query.where(Relation.exists(boss, row => Query.gt(employee.salary, row.salary)))
  )
  expect(Pg.Renderer.make().render(read).sql).toContain(
    'from "employees" as "manager" where (("employees"."managerId" = "manager"."id") and ("employees"."salary" > "manager"."salary"))'
  )
})

test("all relation predicates recheck the link when callers copy or supply a plain object", () => {
  const untyped = unsafeAny(Relation)
  const disconnected = { ...articles, on: Query.eq(p.author, 1) }
  expect(() => untyped.exists(disconnected)).toThrow(/both tables/)
  expect(() => untyped.none({ kind: "many", from: authors, to: p, on: disconnected.on })).toThrow(/both tables/)
  expect(() => untyped.every(disconnected, () => articles.on)).toThrow(/both tables/)
})
