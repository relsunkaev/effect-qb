import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Index, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { unsafeNever } from "../../helpers/unsafe.ts"
import { runPostgres } from "./helpers.ts"

test("bulk upsert uses replacement keys and rejects ineligible targets before dispatch", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const opts = { deferrable: true }
    const base = Table.make("qb_bulk_target", {
      code: Column.text(), amount: Column.int(), ref: Column.int().pipe(Pg.Column.unique.options(opts))
    })
    const indexed = base.pipe(Index.make(t => t.code).pipe(
      Pg.Index.uniqueIndex, Pg.Index.key((t: typeof base) => t.amount)
    ))
    yield* sql.unsafe(`create temporary table qb_bulk_target (
      code text not null, amount int not null, ref int unique deferrable
    ) on commit drop`)
    yield* sql.unsafe("create unique index on qb_bulk_target (amount)")
    yield* sql.unsafe("create unique index on qb_bulk_target (ref)")
    const overlap = indexed.pipe(Index.make((t: typeof indexed) => t.ref).pipe(Pg.Index.uniqueIndex))
    const row = { code: "a", amount: 1, ref: 2 }
    yield* Pg.Bulk.insert(indexed, [row])
    // A deferrable key still blocks inference when an immediate unique index matches too.
    for (const key of ["code", "ref"]) {
      const failure = yield* Effect.flip(Pg.Bulk.upsert(overlap, [row], { target: unsafeNever(key) }))
      expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    }
    const updated = yield* Pg.Bulk.upsert(indexed, [{ ...row, code: "b" }], {
      target: "amount", update: { code: Query.excluded(indexed.code) }, returning: { code: indexed.code }
    })
    expect(updated).toEqual([{ code: "b" }])
  }))))
