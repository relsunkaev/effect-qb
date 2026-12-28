import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import { pipe } from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Selection, Statement, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { runMysql, runPostgres, withPostgresLock } from "./helpers.ts"

const author = Table.alias(Table.make("qb_optional_authors", {
  id: Column.int(), username: Column.text(), note: Column.text()
}), "author")
const profile = Table.alias(Table.make("qb_optional_profiles", {
  id: Column.int(), owner: Column.int(), bio: Column.text().pipe(Column.nullable),
  label: Column.json(Schema.OptionFromNullOr(Schema.String)),
  data: Column.json(Schema.Struct({ count: Schema.NumberFromString }).pipe(
    Schema.encodeKeys({ count: "stored_count" })
  ))
}), "profile")

const read = Query.select({
  author: pipe(author.columns, Struct.pick(["id", "username"]), Struct.renameKeys({ username: "handle" })),
  details: pipe(profile.columns, Struct.omit(["owner"]), Selection.optional(profile.id)),
  short: Selection.optional(profile.id, { bio: Query.as(profile.bio, "short_bio") }),
  ordinary: { bio: profile.bio }
}).pipe(
  Query.from(author), Query.leftJoin(profile, Query.eq(author.id, profile.owner)), Query.orderBy(author.id)
)
const lookup = Statement.make({ id: author.id }, ({ id }) => read.pipe(Query.where(Query.eq(author.id, id))))
const expected = [
  {
    author: { id: 1, handle: "ada" }, details: { id: 0, bio: null, label: Option.none(), data: { count: 42 } },
    short: { bio: null }, ordinary: { bio: null }
  },
  { author: { id: 2, handle: "sam" }, details: null, short: null, ordinary: { bio: null } }
] as const satisfies Query.ResultRows<typeof read>

type Read = Effect.Effect<Query.ResultRows<typeof read>, unknown, SqlClient.SqlClient>

const exercise = (direct: Read, prepared: Read, find: (input: Statement.InputOf<typeof lookup>) => Read) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    // Keep the temporary tables on one connection. Seed the stored representation
    // independently of the query builder, including a present row with a zero key.
    yield* sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("create temporary table qb_optional_authors (id integer primary key, username text, note text)")
      yield* sql.unsafe("create temporary table qb_optional_profiles (id integer primary key, owner integer, bio text, label json not null, data json)")
      yield* sql.unsafe("insert into qb_optional_authors values (1, 'ada', 'private'), (2, 'sam', 'private')")
      yield* sql.unsafe(`insert into qb_optional_profiles values (0, 1, null, 'null', '{"stored_count":"42"}')`)
      const rows = yield* direct
      expect(rows).toEqual(expected)
      expect(rows.every(Schema.is(Query.resultSchema(read)))).toBe(true)
      expect(yield* prepared).toEqual(expected)
      expect(yield* find({ id: 2 })).toEqual([expected[1]])
      expect(yield* find({ id: 1 })).toEqual([expected[0]])
      yield* sql.unsafe("drop table qb_optional_profiles")
      yield* sql.unsafe("drop table qb_optional_authors")
    }))
  })

test("PostgreSQL distinguishes a missing joined row from an all-null optional selection", () => {
  const db = Pg.Executor.make()
  return withPostgresLock(() => runPostgres(exercise(db.execute(read), db.prepare(read).execute, db.prepare(lookup).execute)))
})

test("MySQL distinguishes a missing joined row from an all-null optional selection", () => {
  const db = My.Executor.make()
  return runMysql(exercise(db.execute(read), db.prepare(read).execute, db.prepare(lookup).execute))
})

test("SQLite distinguishes a missing joined row from an all-null optional selection", () => {
  const db = Sq.Executor.make()
  return Effect.runPromise(exercise(db.execute(read), db.prepare(read).execute, db.prepare(lookup).execute).pipe(
    Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  ))
})
