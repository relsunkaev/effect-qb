import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Index, Query, Statement, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Search from "effect-qb/postgres/full-text"
import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL indexes a generated search vector and ranks prepared web searches", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const books = Pg.Schema.make("qb_full_text").table("books", {
      id: Column.int(),
      title: Column.text(),
      terms: Search.vectorColumn().pipe(Column.generated(
        Search.toVector("english", Query.column("title", Type.text()))
      )),
      saved: Search.queryColumn().pipe(Column.nullable)
    }).pipe(Index.make(t => t.terms).pipe(Pg.Index.using("gin")))
    const catalog = Pg.Metadata.fromDiscoveredValues([books])
    const plan = planPostgresSchemaDiff(catalog, Pg.Metadata.fromDiscoveredValues([]))
    expect(plan.safeChanges.map(change => change.kind)).toEqual(["createSchema", "createTable", "createIndex"])
    for (const change of plan.safeChanges) yield* sql.unsafe(change.sql!)
    const observed = yield* introspectPostgresSchema({ schemas: ["qb_full_text"] })
    expect(planPostgresSchemaDiff(catalog, observed).changes).toEqual([])

    const executor = Pg.Executor.make()
    yield* Pg.Executor.insertMany(books, [
      { id: 1, title: "Red cats", saved: "cat & red" },
      { id: 2, title: "Red cats and red cats", saved: null },
      { id: 3, title: "Blue birds", saved: null }
    ])

    const reader = executor.pipe(Pg.Executor.readOnly)
    const find = reader.prepare(Statement.make({ input: books.title }, ({ input }) => {
      const query = Search.webSearchQuery("english", input)
      const score = Search.rank(books.terms, query)
      return Query.select({ id: books.id, score, query }).pipe(
        Query.from(books), Query.where(Search.matches(books.terms, query)), Query.orderBy(score, "desc")
      )
    }))
    const cats = yield* find.execute({ input: '"red cat" -bird' })
    expect(cats.map(row => row.id)).toEqual([2, 1])
    expect(cats[0]!.query).toContain("'cat'")
    expect(cats[0]!.score).toBeGreaterThan(cats[1]!.score)
    expect((yield* find.execute({ input: "bird" })).map(row => row.id)).toEqual([3])

    const rows = yield* reader.execute(Query.select({
      terms: books.terms, saved: books.saved,
      hits: Search.matches(books.terms, books.saved),
      score: Search.rankCd(books.terms, books.saved)
    }).pipe(Query.from(books), Query.orderBy(books.id)))
    expect(rows[0]).toMatchObject({ terms: "'cat':2 'red':1", saved: "'cat' & 'red'", hits: true })
    expect(rows[0]!.score).toBeGreaterThan(0)
    expect(rows[1]).toMatchObject({ saved: null, hits: null, score: null })
    const source = Query.select({
      terms: Search.toVector("english", books.title), saved: books.saved
    }).pipe(Query.from(books), Query.as("source"))
    const nested = Query.select({ terms: source.terms, saved: source.saved }).pipe(
      Query.from(source), Query.where(Search.matches(source.terms, source.saved))
    )
    expect(yield* reader.execute(nested)).toEqual([{ terms: "'cat':2 'red':1", saved: "'cat' & 'red'" }])
    yield* sql.unsafe("drop schema qb_full_text cascade")
  })))))

test("PostgreSQL differentiates plain, phrase and explicit tsquery syntax", () =>
  withPostgresLock(() => runPostgres(Effect.gen(function*() {
    const terms = Search.toVector("english", "quick brown foxes")
    const select = Query.select({
      plain: Search.matches(terms, Search.plainQuery("english", "quick fox")),
      phrase: Search.matches(terms, Search.phraseQuery("english", "quick fox")),
      prefix: Search.matches(terms, Search.toQuery("english", "brow:* & fox")),
      simple: Search.matches(Search.toVector("simple", "foxes"), Search.plainQuery("simple", "fox")),
      missing: Search.matches(terms, Search.plainQuery("english", null))
    })
    expect(yield* Pg.Executor.make().execute(select)).toEqual([
      { plain: true, phrase: false, prefix: true, simple: false, missing: null }
    ])
  }))))
