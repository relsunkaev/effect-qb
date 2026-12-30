import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query as Q, Table } from "effect-qb"
import { Executor } from "effect-qb/sqlite"

test("column codecs receive decoded inputs and equality respects NOCASE", () =>
  Effect.runPromise(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE TABLE entries (id integer, value text, label text COLLATE NOCASE)`
    yield* sql`INSERT INTO entries VALUES (1, '42', 'alice')`
    const entries = Table.make("entries", {
      id: Column.int().pipe(Column.brand),
      value: Column.text().pipe(Column.schema(Schema.NumberFromString)),
      label: Column.text().pipe(Column.nullable)
    })
    const db = Executor.make()
    const base = Q.select({ id: entries.id, value: entries.value, label: entries.label }).pipe(Q.from(entries))
    const rows = yield* db.execute(base.pipe(Q.where(Q.and(Q.eq(entries.value, 42), Q.eq(entries.id, 1)))))
    expect(rows[0]?.value).toBe(42)
    expect(Number(rows[0]?.id)).toBe(1)
    for (const condition of [
      Q.eq(entries.label, "Alice"),
      Q.in(entries.label, "Dave", "ALICE"),
      Q.isNotDistinctFrom("ALICE", entries.label)
    ]) {
      const matches = yield* db.execute(base.pipe(Q.where(condition)))
      expect(matches[0]?.label).toBe("alice")
    }
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))
