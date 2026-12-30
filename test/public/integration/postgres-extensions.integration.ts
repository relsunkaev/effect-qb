import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Cast, Column, Query, Statement, Table, Type } from "#standard"
import * as Pg from "#postgres"
import * as Trigram from "../../../packages/querybuilder/src/postgres/trigram.ts"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL executes schema-qualified pg_trgm functions and operators with typed operands", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_trigram")
    yield* sql.unsafe("create extension if not exists pg_trgm with schema qb_trigram")
    const [extension] = yield* sql.unsafe<{ name: string; version: string }>(
      "select nspname as name, extversion as version from pg_extension join pg_namespace on extnamespace = pg_namespace.oid where extname = 'pg_trgm'"
    )
    const trigram = Trigram.make(extension!.name)
    const docs = Table.make("qb_trigram_docs", {
      title: Column.text().pipe(Column.nullable)
    })
    const executor = Pg.Executor.make().pipe(Pg.Executor.readOnly)
    const installed = Pg.Extension.install({ name: "pg_trgm", schema: extension!.name, version: extension!.version })
    const similarity = Pg.Function.define({
      ...installed.declaration, name: "similarity", parameters: [Type.text(), Type.text()], returns: Pg.Type.float4(),
      supportedVersions: [extension!.version], readOnly: true, volatility: "immutable", returnsSet: false
    })
    expect(yield* executor.execute(Query.select({ score: similarity("hello", "hello") }))).toEqual([{ score: 1 }])
    yield* sql.unsafe("create temporary table qb_trigram_docs (title text) on commit drop")
    yield* sql.unsafe("insert into qb_trigram_docs values ('hello'), (null)")
    const same = Query.select({
      similarity: trigram.similarity(docs.title, "hello"),
      word: trigram.wordSimilarity(docs.title, "hello"),
      strict: trigram.strictWordSimilarity(docs.title, "hello"),
      matches: trigram.matches(docs.title, "hello"),
      words: trigram.wordMatches(docs.title, "hello"),
      strictWords: trigram.strictWordMatches(docs.title, "hello"),
      distance: trigram.distance(docs.title, "hello"),
      wordDistance: trigram.wordDistance(docs.title, "hello"),
      strictDistance: trigram.strictWordDistance(docs.title, "hello")
    }).pipe(Query.from(docs), Query.orderBy(docs.title))
    expect(yield* executor.execute(same)).toEqual([{
      similarity: 1, word: 1, strict: 1,
      matches: true, words: true, strictWords: true,
      distance: 0, wordDistance: 0, strictDistance: 0
    }, {
      similarity: null, word: null, strict: null,
      matches: null, words: null, strictWords: null,
      distance: null, wordDistance: null, strictDistance: null
    }])

    const reversed = Query.select({
      tokens: trigram.showTrigrams(docs.title),
      match: trigram.wordMatchedBy("say hello there", docs.title),
      strict: trigram.strictWordMatchedBy("say hello there", docs.title),
      distance: trigram.reverseWordDistance("say hello there", docs.title),
      strictDistance: trigram.reverseStrictWordDistance("say hello there", docs.title)
    }).pipe(Query.from(docs), Query.orderBy(docs.title))
    expect(yield* executor.execute(reversed)).toEqual([{
      tokens: ["  h", " he", "ell", "hel", "llo", "lo "],
      match: true, strict: true, distance: 0, strictDistance: 0
    }, {
      tokens: null, match: null, strict: null, distance: null, strictDistance: null
    }])

    const best = Pg.Function.defineAggregate({
      name: "max", parameters: [Pg.Type.float4()], returns: Pg.Type.float4(), readOnly: true
    })
    const search = Query.select({ score: best(trigram.similarity(docs.title, "hello")) }).pipe(
      Query.from(docs), Query.where(trigram.matches(docs.title, "hello"))
    )
    expect(yield* executor.execute(search)).toEqual([{ score: 1 }])
    yield* sql.unsafe("drop schema qb_trigram cascade")
  })))))

test("PostgreSQL decodes defined types from a column, cast and scalar function", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const encoded = Pg.Type.define({ name: "pg_catalog.text", schema: Schema.NumberFromString })
    const keys = Table.make("qb_codec_keys", { id: encoded.column() })
    const checked = Pg.Type.checked({
      name: "pg_catalog.text", schema: Schema.NumberFromString, storage: Type.text(), wire: Schema.String
    })
    const checkedKeys = Table.make("qb_codec_keys", { id: checked.column() })
    const trim = Pg.Function.define({
      schema: "pg_catalog", name: "btrim", parameters: [Type.text()], returns: encoded, nullability: "propagate"
    })
    const executor = Pg.Executor.make()
    yield* sql.unsafe("create temporary table qb_codec_keys (id text not null) on commit drop")
    yield* executor.execute(Query.insert(keys, { id: 42 }))
    const fields = { id: keys.id, fn: trim(" 123 "), cast: Cast.to("900", encoded) }
    const read = Query.select({ ...fields, stored: Pg.Jsonb.buildObject(fields) }).pipe(Query.from(keys))
    expect(yield* executor.execute(read)).toEqual([{
      id: 42, fn: 123, cast: 900, stored: { id: "42", fn: "123", cast: "900" }
    }])
    const equals = Pg.Operator.binary({
      schema: "pg_catalog", operator: "=", left: encoded, right: encoded, result: Pg.Type.bool(), nullability: "propagate"
    })
    const find = executor.prepare(Statement.make({ target: keys.id }, ({ target }) =>
      Query.select({ id: keys.id }).pipe(Query.from(keys), Query.where(equals(keys.id, target)))))
    expect(yield* find.execute({ target: 42 })).toEqual([{ id: 42 }])
    expect(yield* find.execute({ target: 43 })).toEqual([])
    yield* executor.execute(Query.insert(checkedKeys, { id: 73 }))
    const ids = Query.select({ id: checkedKeys.id }).pipe(Query.from(checkedKeys), Query.orderBy(checkedKeys.id))
    expect(yield* executor.execute(ids)).toEqual([{ id: 42 }, { id: 73 }])
  }))))

test("PostgreSQL resolves declared overloads and preserves the full literal input", () =>
  runPostgres(Effect.gen(function*() {
    const chars = Pg.Function.define({
      name: "length", parameters: [Type.char()], returns: Type.int(), nullability: "propagate"
    })
    const bits = Pg.Function.define({
      name: "length", parameters: [Pg.Type.bit()], returns: Type.int(), nullability: "propagate"
    })
    const abs = Pg.Function.define({
      name: "abs", parameters: [Type.real()], returns: Type.real(), nullability: "propagate"
    })
    const query = Query.select({
      chars: chars("book"), bits: bits("101"), magnitude: abs(Query.literal(-2)), missing: abs(Query.literal(null))
    })
    expect(yield* Pg.Executor.make().execute(query)).toEqual([{ chars: 4, bits: 3, magnitude: 2, missing: null }])
  })))
