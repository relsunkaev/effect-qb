import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import { Column, Projection, Query as Q, Selection, Table } from "effect-qb"
import * as Sq from "effect-qb/sqlite"

const sqlite = Sq.Renderer.make()
const code = Column.text().pipe(Column.schema(Schema.NumberFromString))
const a = Table.make("a", { id: Column.int(), code })
const read = Q.select({ id: a.id, info: { code: a.code } }).pipe(Q.from(a))
const first = Projection.compileStrict(read, sqlite)

test("strict decoders share codecs across physical columns, aliases, reordered outputs and CTE rebinding", () => {
  const db = new Database(":memory:")
  try {
    db.exec("create table b (old_id integer, old_code text); insert into b values (9, '42')")
    const b = Table.make("b", {
      old_id: Column.int(),
      old_code: Column.text().pipe(Column.schema(Schema.NumberFromString))
    })
    const select = Q.select({ info: { code: b.old_code }, id: Q.as(b.old_id, "sql_id") }).pipe(Q.from(b))
    const rebound = Q.select({ id: b.old_id, info: { code: b.old_code } }).pipe(Q.from(b), Q.with("history"))
    const derived = Q.select({ id: rebound.id, info: { code: rebound.info.code } }).pipe(Q.from(rebound))
    for (const { rendered } of [Projection.compileStrict(select, sqlite), Projection.compileStrict(derived, sqlite)]) {
      const rows = db.query<Projection.FlatRow, []>(rendered.sql).all()
      expect(first.decode(rendered, rows[0]!)).toEqual({ id: 9, info: { code: 42 } })
      expect(first.decodeRows(rendered, rows)).toEqual([{ id: 9, info: { code: 42 } }])
    }
  } finally {
    db.close()
  }
})

test("equal decoded and encoded types cannot hide two different transformations", () => {
  const offset = Schema.String.pipe(Schema.decodeTo(Schema.Number, {
    decode: SchemaGetter.transform(input => Number(input) + 1),
    encode: SchemaGetter.transform(value => String(value - 1))
  }))
  const c = Table.make("c", { id: Column.int(), code: Column.text().pipe(Column.schema(offset)) })
  const query = Q.select({ id: c.id, info: { code: c.code } }).pipe(Q.from(c))
  const other = Projection.compileStrict(query, sqlite)
  const row = { id: 2, info__code: "40" }
  expect(other.decode(other.rendered, row)).toEqual({ id: 2, info: { code: 41 } })
  expect(() => first.decode(other.rendered, row)).toThrow('["info","code"]')
  expect(() => first.decodeRows(other.rendered, [])).toThrow("Incompatible projection contract")
})

test("only effective driver mappings affect decoder sharing", () => {
  const increment = (value: unknown) => Number(value) + 1
  const mapped = Projection.compileStrict(read, Sq.Renderer.make({ valueMappings: { int: { fromDriver: increment } } }))
  const same = Projection.compileStrict(read, Sq.Renderer.make({
    valueMappings: { int: { fromDriver: increment }, boolean: { fromDriver: () => true } }
  }))
  const row = { id: 2, info__code: "40" }
  expect(mapped.decode(same.rendered, row)).toEqual({ id: 3, info: { code: 40 } })
  expect(() => first.decode(mapped.rendered, row)).toThrow('["id"]')
  const normalized = Projection.compileStrict(read, sqlite, { driverMode: "normalized" })
  expect(() => first.decodeRows(normalized.rendered as never, [])).toThrow("Incompatible projection contract")
  const injected = { rowOffset: 2, valueMappings: { int: { fromDriver: increment } } }
  expect(first.decode(first.rendered, row, injected)).toEqual({ id: 2, info: { code: 40 } })
  expect(() => first.decode(sqlite.render(read) as never, row)).toThrow("Incompatible projection contract")
})

test("optional groups use their application codec and retain the presence bit", () => {
  const b = Table.alias(a, "b")
  const plan = Q.select({ nested: Selection.optional(b.id, { code: b.code }) }).pipe(
    Q.from(a), Q.leftJoin(b, Q.eq(a.id, b.id))
  )
  const decoder = Projection.compileStrict(plan, sqlite)
  const filtered = Projection.compileStrict(plan.pipe(Q.where(Q.gt(a.id, 0))), sqlite)
  expect(decoder.decodeRows(filtered.rendered, [
    { nested__$present: 0, nested__code: null }, { nested__$present: 1, nested__code: "3" }
  ])).toEqual([{ nested: null }, { nested: { code: 3 } }])
})
