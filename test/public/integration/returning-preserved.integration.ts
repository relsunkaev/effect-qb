import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { Checked, Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"

const items = Table.make("qb_preserve_values", {
  id: Column.int().pipe(Column.primaryKey),
  revision: Column.int(),
  note: Column.text().pipe(Column.nullable)
})
const db = Pg.Executor.make()

test("a PostgreSQL BEFORE trigger cannot silently break a declared returning value", () =>
  withPostgresLock(async () => {
    const finish = Symbol()
    const result = await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql.unsafe("create temporary table qb_preserve_values(id int primary key, revision int not null, note text)")
      const output = { key: items.id, count: items.revision, label: items.note }
      const insert = Q.insert(items, { id: 1, revision: 10, note: null }).pipe(Checked.returningPreserved(output))
      expect(yield* db.execute(insert)).toEqual([{ key: 1, count: 10, label: null }])
      const alias = Table.alias(items, "target")
      const update = Q.update(alias, { revision: 11, note: "updated" }).pipe(
        Q.where(Q.eq(alias.revision, 10)),
        Checked.returningPreserved({ rev: alias.revision, text: alias.note })
      )
      expect(yield* db.execute(update)).toEqual([{ rev: 11, text: "updated" }])

      yield* sql.unsafe(`create function pg_temp.qb_next_revision() returns trigger language plpgsql as $$
        begin new.revision := new.revision + 1; return new; end;
      $$`)
      yield* sql.unsafe(`create trigger increment before update on qb_preserve_values
        for each row execute function pg_temp.qb_next_revision()`)
      const statement = Q.update(items, { revision: 12 }).pipe(Q.where(Q.eq(items.id, 1)))
      const strict = yield* db.execute(statement.pipe(Checked.returningPreserved(output))).pipe(Effect.result)
      expect(Result.isFailure(strict) && strict.failure).toMatchObject({
        _tag: "RowDecodeError", projection: { path: ["count"] }
      })
      const ordinary = yield* db.execute(statement.pipe(Q.returning(output)))
      expect(ordinary).toEqual([{ key: 1, count: 13, label: "updated" }])
      return yield* Effect.fail(finish)
    })).pipe(Effect.result))
    if (Result.isFailure(result) && result.failure !== finish) throw result.failure
    expect(Result.isFailure(result)).toBe(true)
  }))
