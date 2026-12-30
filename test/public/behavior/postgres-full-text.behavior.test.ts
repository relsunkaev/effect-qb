import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Query, Statement, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Search from "effect-qb/postgres/full-text"

const articles = Table.make("articles", {
  id: Column.int(),
  title: Column.text(),
  terms: Search.vectorColumn().pipe(Column.generated(
    Search.toVector("english", Query.column("title", Type.text()))
  )),
  saved: Search.queryColumn().pipe(Column.nullable)
})
const renderer = Pg.Renderer.make()

test("search constructors bind both configuration and search input", () => {
  const phrase = Search.phraseQuery("english", "dog's life")
  const plan = Query.select({ score: Search.rank(articles.terms, phrase) }).pipe(
    Query.from(articles), Query.where(Search.matches(articles.terms, Search.plainQuery("my'config", "rock & roll")))
  )
  const { sql, params } = renderer.render(plan)
  expect(sql).toContain('"ts_rank"("articles"."terms", "phraseto_tsquery"(cast($1 as regconfig), cast($2 as text)))')
  expect(sql).toContain('@@ "plainto_tsquery"(cast($3 as regconfig), cast($4 as text))')
  expect(params).toEqual(["english", "dog's life", "my'config", "rock & roll"])
  expect(Query.analyze(plan)).toMatchObject({ reads: ["articles"], opaque: false, extensions: [] })

  const statement = Statement.make({ input: articles.title }, ({ input }) =>
    Query.select({ id: articles.id }).pipe(Query.from(articles),
      Query.where(Search.matches(articles.terms, Search.webSearchQuery("english", input)))))
  const cached = Pg.Compiler.compile(statement)
  expect(cached.bind({ input: "first" }).params).toEqual(["english", "first"])
  expect(cached.bind({ input: "second" }).params).toEqual(["english", "second"])
})

test("full-text transport projects text but keeps generated columns and nested expressions native", () => {
  const ddl = renderer.render(Query.createTable(articles))
  expect(ddl.sql).toContain(`"terms" tsvector generated always as ("to_tsvector"(cast('english' as regconfig), "title")) stored not null`)
  expect(ddl.sql).toContain('"saved" tsquery')
  expect(ddl.params).toEqual([])
  const source = Query.select({ terms: articles.terms, saved: articles.saved }).pipe(
    Query.from(articles), Query.as("source")
  )
  const plan = Query.select({
    terms: source.terms,
    saved: source.saved,
    score: Search.rankCd(source.terms, source.saved)
  }).pipe(Query.from(source))
  const { sql } = renderer.render(plan)
  expect(sql).toContain('("source"."terms")::pg_catalog.text')
  expect(sql).toContain('("source"."saved")::pg_catalog.text')
  expect(sql).toContain('"ts_rank_cd"("source"."terms", "source"."saved")')
  expect(sql).toContain('select "articles"."terms" as "terms", "articles"."saved" as "saved"')
  const valid = Schema.is(Query.resultSchema(plan))
  expect(valid({ terms: "'hello':1", saved: null, score: null })).toBe(true)
  expect(valid({ terms: "'hello':1", saved: "'hello'", score: "unranked" })).toBe(false)
})

test("serialized search values keep their canonical spelling and reject unrelated SQL expressions", () => {
  const plan = Query.select({ saved: articles.saved }).pipe(
    Query.from(articles), Query.where(Query.eq(articles.saved, Search.toQuery("english", "cat & red")))
  )
  const accepts = Schema.is(Query.resultSchema(plan))
  expect(accepts({ saved: "'cat' & 'red'" })).toBe(true)
  expect(accepts({ saved: null })).toBe(false)
  expect(() => Search.matches(articles.title as never, articles.saved)).toThrow("tsvector")
  expect(() => Search.rank(articles.terms, articles.terms as never)).toThrow("tsquery")
  expect(() => Search.plainQuery(articles.title as never, "cats")).toThrow("regconfig")
  expect(() => Search.toVector("english", articles.id as never)).toThrow("text")
})
