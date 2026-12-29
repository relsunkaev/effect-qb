import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Relation from "effect-qb/relations"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

const author = Table.alias(Table.make("qb_relation_authors", {
  team: Column.int(), id: Column.int()
}), "author")
const article = Table.alias(Table.make("qb_relation_articles", {
  team: Column.int(), owner: Column.int(), score: Column.int().pipe(Column.nullable)
}), "article")
const articles = Relation.many({
  from: author, to: article,
  on: Query.and(Query.eq(author.team, article.team), Query.eq(author.id, article.owner))
})

const positive = (row: typeof article) => Query.gt(row.score, 0)
const base = Query.select({ id: author.id }).pipe(Query.from(author), Query.orderBy(author.id))
const any = base.pipe(Query.where(Relation.exists(articles)))
const none = base.pipe(Query.where(Relation.none(articles, positive)))
const every = base.pipe(Query.where(Relation.every(articles, positive)))
const joined = base.pipe(Query.innerJoin(articles.to, articles.on))

type Read = Effect.Effect<Query.ResultRows<typeof base>, unknown, SqlClient.SqlClient>

const exercise = (hasRows: Read, noPositive: Read, allPositive: Read, matches: Read) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("create temporary table qb_relation_authors (team integer, id integer)")
      yield* sql.unsafe("create temporary table qb_relation_articles (team integer, owner integer, score integer)")
      yield* sql.unsafe("insert into qb_relation_authors values (1, 1), (1, 2), (1, 3), (1, 4)")
      // A different team has a negative score for the same author id. The
      // second author has mixed scores, the third no rows, the fourth NULL.
      yield* sql.unsafe("insert into qb_relation_articles values (1, 1, 5), (2, 1, -1), (1, 2, 1), (1, 2, 0), (1, 4, null)")
      expect(yield* hasRows).toEqual([{ id: 1 }, { id: 2 }, { id: 4 }])
      expect(yield* noPositive).toEqual([{ id: 3 }, { id: 4 }])
      expect(yield* allPositive).toEqual([{ id: 1 }, { id: 3 }])
      expect(yield* matches).toEqual([{ id: 1 }, { id: 2 }, { id: 2 }, { id: 4 }])
      yield* sql.unsafe("drop table qb_relation_articles")
      yield* sql.unsafe("drop table qb_relation_authors")
    }))
  })

test("PostgreSQL relation predicates handle composite keys, empty sets and nulls", () => {
  const db = Pg.Executor.make()
  return withPostgresLock(() => runPostgres(exercise(
    db.execute(any), db.execute(none), db.execute(every), db.execute(joined)
  )))
})

test("MySQL relation predicates handle composite keys, empty sets and nulls", () => {
  const db = My.Executor.make()
  return runMysql(exercise(db.execute(any), db.execute(none), db.execute(every), db.execute(joined)))
})

test("SQLite relation predicates handle composite keys, empty sets and nulls", () => {
  const db = Sq.Executor.make()
  return Effect.runPromise(exercise(db.execute(any), db.execute(none), db.execute(every), db.execute(joined)).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
})
