import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Checked, Column, Projection, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("preserved_items", {
  id: Column.int().pipe(Column.primaryKey),
  revision: Column.int(),
  note: Column.text().pipe(Column.nullable),
  active: Column.boolean().pipe(Column.default(Q.literal(true))),
  derived: Column.int().pipe(Column.generated(Q.literal(1)))
})
const fields = { key: items.id, fields: { rev: items.revision, content: items.note }, active: items.active, generated: items.derived }
const write = Q.insert(items, { id: 42, revision: 7, note: null })
const insert = write.pipe(Checked.returningPreserved(fields))
const sqlite = SqliteClient.layer({ filename: ":memory:", disableWAL: true })
const db = Sq.Executor.make()

test("preserved writes verify literal aliases without changing SQL or ordinary RETURNING", () => {
  const normal = write.pipe(Q.returning(fields))
  const renderer = Pg.Renderer.make()
  expect(renderer.render(insert).sql).toEqual(renderer.render(normal).sql)
  expect(renderer.render(insert).params).toEqual(renderer.render(normal).params)
  const row = { key: 42, fields: { rev: 7, content: null }, active: true, generated: 1 }
  const accepts = Schema.is(Q.resultSchema(insert))
  expect(accepts(row)).toBe(true)
  expect(accepts({ ...row, key: 43 })).toBe(false)
  expect(accepts({ ...row, fields: { rev: 8, content: null } })).toBe(false)
  expect(accepts({ ...row, fields: { rev: 7, content: "trigger" } })).toBe(false)
  expect(accepts({ ...row, active: false, generated: 3 })).toBe(true)
  expect(Schema.is(Q.resultSchema(normal))({ ...row, key: 43 })).toBe(true)
  const q = write.pipe(Checked.returningPreserved({ n: items.revision }))
  expect(() => Projection.compile(q).decode(renderer.render(q), { n: 8 })).toThrow()
  expect(() => Q.onConflict("id")(insert as never)).toThrow("conflict")
  expect(() => Checked.returningPreserved(fields)(Q.delete(items) as never)).toThrow("INSERT or UPDATE")
})

test("SQLite reads the assigned values after updates, even when filters describe the old row", () =>
  Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(items))
    expect(yield* db.execute(insert)).toEqual([
      { key: 42, fields: { rev: 7, content: null }, active: true, generated: 1 }
    ])
    const changed = Q.update(items, { revision: 8, note: "new", active: false }).pipe(
      Checked.returningPreserved(fields), Q.where(Q.and(Q.eq(items.revision, 7), Q.isNull(items.note)))
    )
    expect(yield* db.execute(changed)).toEqual([
      { key: 42, fields: { rev: 8, content: "new" }, active: false, generated: 1 }
    ])
    const cleared = Q.update(items, { note: null }).pipe(
      Q.where(Q.isNotNull(items.note)), Checked.returningPreserved({ value: items.note })
    )
    expect(yield* db.execute(cleared)).toEqual([{ value: null }])
    expect(Schema.is(Q.resultSchema(cleared))({ value: "old" })).toBe(false)
    const conflict = write.pipe(Q.onConflict("id", { update: { revision: 11 } }), Checked.returningPreserved(fields))
    expect(yield* db.execute(conflict)).toEqual([
      { key: 42, fields: { rev: 11, content: null }, active: false, generated: 1 }
    ])
  }).pipe(Effect.provide(sqlite))))

test("source expressions and decoded columns retain their own schemas", () => {
  const q = Q.update(items, { revision: items.revision }).pipe(Checked.returningPreserved({ n: items.revision }))
  expect(Schema.is(Q.resultSchema(q))({ n: 12 })).toBe(true)
  const source = Q.insert(items).pipe(
    Q.from(Q.values([{ id: 1, revision: 1 }, { id: 2, revision: 3 }])), Checked.returningPreserved({ key: items.id })
  )
  expect(Schema.is(Q.resultSchema(source))({ key: 2 })).toBe(true)
  const transformed = Table.make("decoded", { value: Column.text().pipe(Column.schema(Schema.NumberFromString)) })
  const changed = Q.insert(transformed, { value: 1 }).pipe(Checked.returningPreserved({ result: transformed.value }))
  expect(Schema.is(Q.resultSchema(changed))({ result: 2 })).toBe(true)
  expect(Projection.compile(changed).decode(Pg.Renderer.make().render(changed), { result: "2" })).toEqual({ result: 2 })
})

test("a normalizing text codec cannot silently change an asserted literal", () => {
  const records = Table.make("trimmed", { value: Column.text().pipe(Column.schema(Schema.Trim)) })
  const plan = Q.insert(records, { value: " original " })
  const read = plan.pipe(Checked.returningPreserved({ value: records.value }))
  const statement = Pg.Renderer.make().render(read)
  expect(statement.params).toEqual(["original"])
  expect(Projection.compile(read).decode(statement, { value: " rewritten " })).toEqual({ value: "rewritten" })
  expect(Schema.is(Q.resultSchema(read))({ value: "replaced" })).toBe(true)
})
