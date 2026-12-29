import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Cast, Column, Query, Statement } from "effect-qb"
import * as Errors from "effect-qb/errors"
import * as Pg from "effect-qb/postgres"
import * as Citext from "effect-qb/postgres/citext"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL enforces citext uniqueness and preserves spelling outside the search path", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_citext")
    yield* sql.unsafe("create extension if not exists citext with schema qb_citext")
    const [extension] = yield* sql.unsafe<{ name: string }>(
      "select nspname as name from pg_extension join pg_namespace on extnamespace = pg_namespace.oid where extname = 'citext'"
    )
    yield* sql.unsafe("set local search_path = pg_catalog")
    const ci = Citext.make(extension!.name)
    const accounts = Pg.Schema.make("qb_citext").table("accounts", {
      email: ci.column().pipe(Column.unique),
      alias: ci.column().pipe(Column.nullable)
    })
    const executor = Pg.Executor.make()
    yield* executor.execute(Query.createTable(accounts))
    yield* executor.execute(Query.insert(accounts, { email: "Ada@Example.org" }))

    const find = executor.prepare(Statement.make({ email: accounts.email }, ({ email }) =>
      Query.select({
        email: accounts.email,
        different: ci.neq(accounts.email, email),
        matches: ci.like(accounts.email, "aDA@%"),
        optional: ci.eq(accounts.alias, "ada"),
        label: Cast.to("Ada", ci.type())
      }).pipe(Query.from(accounts), Query.where(ci.eq(accounts.email, email)))))
    expect(yield* find.execute({ email: "ada@example.org" })).toEqual([{
      email: "Ada@Example.org", different: false, matches: true, optional: null, label: "Ada"
    }])
    expect(yield* find.execute({ email: "bob@example.org" })).toEqual([])

    // With the operator visible, generic equality must also decode the original spelling.
    yield* sql.unsafe("select set_config('search_path', 'pg_catalog, ' || quote_ident($1), true)", [extension!.name])
    const read = Query.select({ email: accounts.email }).pipe(Query.from(accounts))
    for (const condition of [
      Query.eq(accounts.email, "ada@example.org"),
      Query.eq("ada@example.org", accounts.email),
      Query.isNotDistinctFrom(accounts.email, "ada@example.org"),
      Query.in(accounts.email, "ada@example.org", "bob@example.org")
    ]) {
      expect(yield* executor.execute(read.pipe(Query.where(condition)))).toEqual([{ email: "Ada@Example.org" }])
    }

    const duplicate = yield* executor.execute(Query.insert(accounts, { email: "ADA@example.org" }))
      .pipe(Pg.Executor.withNormalizedTransaction, Effect.flip)
    expect(Errors.isUniqueViolation(duplicate)).toBe(true)
    yield* sql.unsafe("drop schema qb_citext cascade")
  })))))
