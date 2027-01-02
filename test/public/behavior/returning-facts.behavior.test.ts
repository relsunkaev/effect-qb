import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import { Column, Query as Q, Table } from "effect-qb"
import { Executor } from "effect-qb/sqlite"

const a = Table.make("a", {
  id: Column.int().pipe(Column.primaryKey),
  n: Column.int(),
  v: Column.text().pipe(Column.nullable)
})
const b = Table.alias(a, "b")
const c = Table.alias(a, "c")
const client = SqliteClient.layer({ filename: ":memory:", disableWAL: true })
const db = Executor.make()

test("UPDATE RETURNING decodes the new value in both directions", () =>
  Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(a))
    yield* db.execute(Q.insert(a, { id: 1, n: 1, v: "before" }))
    expect(yield* db.execute(Q.update(a, { n: 2, v: null }).pipe(
      Q.where(Q.and(Q.eq(a.n, 1), Q.isNotNull(a.v))), Q.returning({ n: a.n, v: a.v })
    ))).toEqual([{ n: 2, v: null }])
    expect(yield* db.execute(Q.update(a, { v: "after" }).pipe(
      Q.returning({ v: a.v }), Q.where(Q.isNull(a.v))
    ))).toEqual([{ v: "after" }])
  }).pipe(Effect.provide(client))))

test("a later outer join can null-extend an earlier inner match", () =>
  Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(a))
    yield* db.execute(Q.insert(a, { id: 1, n: 1, v: null }))
    yield* db.execute(Q.insert(a, { id: 2, n: 2, v: null }))
    const joined = Q.select({ n: a.n }).pipe(
      Q.from(a), Q.innerJoin(b, Q.and(Q.eq(a.id, b.id), Q.eq(a.n, 2)))
    )
    for (const query of [
      joined.pipe(Q.rightJoin(c, Q.eq(b.id, c.id))),
      joined.pipe(Q.fullJoin(c, Q.eq(b.id, c.id)))
    ]) {
      expect(yield* db.execute(query.pipe(Q.orderBy(c.id)))).toEqual([{ n: null }, { n: 2 }])
    }
    expect(yield* db.execute(joined.pipe(
      Q.where(Q.eq(a.n, 2)), Q.rightJoin(c, Q.eq(b.id, c.id))
    ))).toEqual([{ n: 2 }])
  }).pipe(Effect.provide(client))))
