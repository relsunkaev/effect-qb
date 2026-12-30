import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Cast, Column, Query as Q, Table, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const uuid = "c81a4dea-bc4e-11ed-afa1-0242ac120002"
const account = Table.make("accounts", {
  id: Column.int().pipe(Column.primaryKey),
  label: Column.text(),
  key: Column.uuid()
})
const incoming = Table.alias(account, "incoming")
const row = { id: 1, label: uuid, key: uuid }
const pg = Pg.Renderer.make()

test("PostgreSQL rejects typed text in every UUID assignment before execution", () => {
  const text = Cast.to(uuid, Type.text())
  const selected = Q.select({ id: account.id, label: account.label, key: account.label }).pipe(Q.from(account))
  const projected = Q.select({ id: Q.literal(2), label: Q.literal(uuid), key: Q.literal(uuid) })
  const update = Q.update(account, { key: account.label })
  const insertSelect = Q.insert(account).pipe(Q.from(selected))
  for (const plan of [
    update, insertSelect, Q.insert(account, { ...row, key: text }),
    Q.insert(account).pipe(Q.from(Q.unionAll(projected, projected))),
    Q.insert(account).pipe(Q.from(Q.values([row, { ...row, key: text }]))),
    Q.insert(account).pipe(Q.from(Q.unnest({ id: [1], label: [uuid], key: [text] }, "seed"))),
    Q.insert(account, row).pipe(Q.onConflict("id", { update: { key: account.label } })),
    Q.upsert(account, row, "id", { key: Q.excluded(account.label) }),
    Q.merge(account, incoming, Q.eq(account.id, incoming.id), { whenMatched: { update: { key: incoming.label } } }),
    Q.merge(account, incoming, Q.eq(account.id, incoming.id), { whenNotMatched: { values: { ...row, key: incoming.label } } })
  ]) {
    expect(() => pg.render(unsafeAny(plan))).toThrow("Unsupported postgres assignment without an explicit cast")
  }
  expect(pg.render(Q.update(account, { label: account.key })).sql).toContain('"label" = "accounts"."key"')
  expect(pg.render(Q.update(account, { key: Cast.to(account.label, Type.uuid()) })).sql).toContain('cast("accounts"."label" as uuid)')
  expect(pg.render(Q.insert(account).pipe(Q.from(projected))).params).toEqual([2, uuid, uuid])
  expect(My.Renderer.make().render(insertSelect).sql).toContain("select")
  expect(Sq.Renderer.make().render(update).sql).toContain('"key" = "accounts"."label"')
})

const numbers = Table.make("numbers", {
  number: Column.text().pipe(Column.schema(Schema.NumberFromString))
})
const source = Table.make("source", { text: Column.text() })

test("application values are encoded exactly once across write forms", () => {
  expect(pg.render(Q.update(numbers, { number: Q.literal(42) })).params).toEqual(["42"])
  expect(pg.render(Q.insert(numbers).pipe(Q.from(Q.values([{ number: 42 }])))).params).toEqual(["42"])
  expect(pg.render(Q.insert(numbers).pipe(Q.from(Q.unnest({ number: [42] }, "seed")))).params).toEqual([["42"]])
  const stored: number = unsafeAny("42")
  for (const plan of [
    Q.update(numbers, { number: stored }),
    Q.insert(numbers, { number: Q.literal(stored) }),
    Q.insert(numbers).pipe(Q.from(Q.values([{ number: stored }]))),
    Q.insert(numbers).pipe(Q.from(Q.unnest({ number: [stored] }, "seed")))
  ]) {
    expect(() => pg.render(unsafeAny(plan))).toThrow("Expected number")
  }
})

test("SQLite INSERT SELECT transfers stored values and decodes the destination column", () =>
  Effect.runPromise(Effect.gen(function*() {
    const db = Sq.Executor.make()
    yield* db.execute(Q.createTable(source))
    yield* db.execute(Q.createTable(numbers))
    yield* db.execute(Q.insert(source, { text: "42" }))
    const copy = Q.insert(numbers).pipe(Q.from(Q.select({ number: source.text }).pipe(Q.from(source))))
    expect(Sq.Renderer.make().render(copy).params).toEqual([])
    yield* db.execute(copy)
    expect(yield* db.execute(Q.select({ number: numbers.number }).pipe(Q.from(numbers)))).toEqual([{ number: 42 }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })))))

test("nested text normalization preserves the application shape", () => {
  const docs = Table.make("docs", {
    doc: Column.json(Schema.Struct({ title: Schema.Trim })),
    measurements: Column.json(Schema.Struct({ value: Schema.NumberFromString }))
  })
  expect(pg.render(Q.update(docs, { doc: { title: " padded " } })).params).toEqual(['{"title":"padded"}'])
  const encoded: number = unsafeAny("42")
  expect(() => pg.render(Q.update(docs, { measurements: { value: encoded } }))).toThrow("Expected number")
})
