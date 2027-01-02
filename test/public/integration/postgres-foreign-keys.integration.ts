import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, ForeignKey, PrimaryKey, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres } from "./helpers.ts"

test("PostgreSQL enforces composite and inline references across compatible storage types", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Pg.Schema.make("pg_temp")
    const owners = db.table("qb_key_owners", {
      tenant: Column.int().pipe(Column.unique),
      sequence: Pg.Column.int8(),
      slug: Column.text().pipe(Column.unique),
      amount: Column.number().pipe(Column.unique)
    }, PrimaryKey.make(t => [t.tenant, t.sequence]))

    // Reference the entire primary key in the opposite order. Both integer
    // pairs have different widths and each inline reference needs a cast.
    const entries = db.table("qb_key_entries", {
      sequence: Column.int(),
      tenant: Pg.Column.int2(),
      slug: Column.varchar(8).pipe(Column.references(Pg.ForeignKey.references(owners, t => t.slug))),
      amount: Column.int().pipe(Column.references(Pg.ForeignKey.references(owners, t => t.amount)))
    }, ForeignKey.make(t => [t.sequence, t.tenant], Pg.ForeignKey.references(owners, t => [t.sequence, t.tenant])))
    const executor = Pg.Executor.make()
    yield* executor.execute(Query.createTable(owners))
    yield* executor.execute(Query.createTable(entries))
    yield* executor.execute(Query.insert(owners, {
      tenant: 2, sequence: Column.checkValue(owners.sequence, "7"), slug: "a", amount: Column.checkValue(owners.amount, "12")
    }))
    const row = { tenant: 2, sequence: 7, slug: "a", amount: 12 }
    yield* executor.execute(Query.insert(entries, row))

    for (const invalid of [{ ...row, tenant: 3 }, { ...row, slug: "b" }, { ...row, amount: 13 }]) {
      const error = yield* Effect.flip(sql.withTransaction(executor.execute(Query.insert(entries, invalid))))
      expect(error).toMatchObject({ condition: "foreign_key_violation" })
    }

    // PostgreSQL casts int to numeric for this FK, but rejects the reverse.
    const reverse = yield* Effect.flip(sql.withTransaction(sql.unsafe(
      "create temporary table qb_reverse (amount numeric references qb_key_owners (tenant))"
    )))
    expect(Pg.Errors.normalizePostgresDriverError(reverse)).toMatchObject({ condition: "datatype_mismatch" })
  }))))
