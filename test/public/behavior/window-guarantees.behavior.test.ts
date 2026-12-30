import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Function as F, Query as Q, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { windowScenarios } from "../conformance/window.js"

const entries = Table.make("entries", {
  id: Column.int(),
  score: Column.int().pipe(Column.nullable),
  label: Column.text()
})
const spec = { orderBy: [{ value: entries.id }] } as const
const client = SqliteClient.layer({ filename: ":memory:", disableWAL: true })
const db = Sq.Executor.make()
const count = Q.count(entries.id)

test("zero offset reads the current row while a default handles only missing rows", () =>
  Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(entries))
    yield* db.execute(Q.insert(entries, { id: 1, score: null, label: "one" }))
    yield* db.execute(Q.insert(entries, { id: 2, score: 20, label: "two" }))
    const other = Table.alias(entries, "other")
    const present = Q.isNotNull(entries.score)
    const query = Q.select({
      before: Q.lag(entries.id, { spec, default: 0 }),
      current: Q.lead(entries.id, { spec, offset: 0 }),
      priorValue: Q.lag(entries.score, { spec, default: 99 }),
      scoped: Q.case().when(present, Q.lead(entries.score, { spec, offset: 0 })).else(1),
      adjacent: Q.case().when(present, Q.lag(entries.score, { spec, default: 0 })).else(1),
      joined: Q.lead(other.id, { spec, default: 3 })
    }).pipe(Q.from(entries), Q.leftJoin(other, Q.and(Q.eq(other.id, entries.id), Q.eq(other.id, 1))), Q.orderBy(entries.id))
    const rows = yield* db.execute(query)
    expect(rows).toEqual([
      { before: 0, current: 1, priorValue: 99, scoped: 1, adjacent: 1, joined: null },
      { before: 1, current: 2, priorValue: null, scoped: 20, adjacent: null, joined: 3 }
    ])
    const accepts = Schema.is(Q.resultSchema(query))
    expect(rows.every(accepts)).toBe(true)
    for (const field of ["current", "before", "scoped"]) {
      expect(accepts({ ...rows[0], [field]: null })).toBe(false)
    }
    const byId = Q.select({
      earlier: Q.lag(entries.id, { spec, offset: 0, default: 2 }),
      later: Q.lead(entries.id, { spec, offset: 0 })
    }).pipe(Q.from(entries), Q.where(Q.eq(entries.id, 1)))
    expect(yield* db.execute(byId)).toEqual([{ earlier: 1, later: 1 }])
    expect(Schema.is(Q.resultSchema(byId))({ earlier: 2, later: 1 })).toBe(false)
    expect(Schema.is(Q.resultSchema(byId))({ earlier: 1, later: 2 })).toBe(false)
    const filtered = Q.select({
      prior: Q.lag(entries.score, { spec, default: 77 }),
      zero: Q.lead(entries.score, { spec, offset: 0, default: null }),
      missing: Q.lead(entries.score, { spec, default: null })
    }).pipe(Q.from(entries), Q.where(present))
    const values = yield* db.execute(filtered)
    expect(values).toEqual([{ prior: 77, zero: 20, missing: null }])
    expect(Schema.is(Q.resultSchema(filtered))({ prior: null, zero: 20, missing: null })).toBe(false)
  }).pipe(Effect.provide(client))))

test("window offsets and frame boundaries validate dynamically supplied values", () => {
  for (const offset of [-1, 1.5, Number.NaN, Infinity, 2 ** 53]) {
    expect(() => F.lag(entries.id, { spec, offset })).toThrow("safe integer")
    expect(() => F.lead(entries.id, { spec, offset, default: 1 })).toThrow("safe integer")
    expect(() => Pg.Function.over(count, { frame: { unit: "rows", start: { preceding: offset } } })).toThrow("safe integer")
    expect(() => My.Function.lastValue(entries.id, {
      ...spec, frame: { unit: "rows", start: "currentRow", end: { following: offset } }
    })).toThrow("safe integer")
  }
  const over = (frame: unknown) => Pg.Function.over(count, { frame } as never)
  expect(() => over({ unit: "rows", start: "unboundedFollowing" })).toThrow("cannot start")
  expect(() => over({ unit: "rows", start: "currentRow", end: "unboundedPreceding" })).toThrow("cannot end")
  expect(() => over({ unit: "rows", start: { following: 1, preceding: 1 } })).toThrow("one direction")
  expect(() => over({ unit: "rows", start: { following: 0 } })).toThrow("starting category")
  expect(() => over({ unit: "rows", start: "currentRow", end: { preceding: 1 } })).toThrow("starting category")
})

test("ordering requirements reflect dialect, frame unit and offset", () => {
  const range = { unit: "range", start: { preceding: 1 } } as const
  expect(() => Pg.Function.over(count, { frame: { unit: "groups", start: "currentRow" } } as never)).toThrow("ORDER BY")
  expect(() => Pg.Function.over(count, { frame: range } as never)).toThrow("exactly one")
  const orderBy = [...spec.orderBy, ...spec.orderBy]
  expect(() => Sq.Function.over(count, { orderBy, frame: range })).toThrow("exactly one")
  expect(() => My.Function.firstValue(entries.id, { orderBy: [{ value: entries.label }], frame: range } as never))
    .toThrow("numeric ordering key")
})

test("SQLite preserves legal empty frames and text RANGE peer semantics", () =>
  Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(entries))
    yield* db.execute(Q.insert(entries, { id: 1, score: null, label: "one" }))
    yield* db.execute(Q.insert(entries, { id: 2, score: 20, label: "two" }))
    const rows = yield* db.execute(Q.select({
      empty: Sq.Function.over(count, { ...spec, frame: { unit: "rows", start: { preceding: 1 }, end: { preceding: 2 } } }),
      peers: Sq.Function.over(count, { frame: { unit: "groups", start: "currentRow" } }),
      text: Sq.Function.over(count, {
        orderBy: [{ value: entries.label }], frame: { unit: "range", start: { preceding: 2 } }
      })
    }).pipe(Q.from(entries)))
    expect(rows.map(row => [Number(row.empty), Number(row.peers), Number(row.text)])).toEqual([[0, 2, 1], [0, 2, 1]])
  }).pipe(Effect.provide(client))))

test("the consuming renderer verifies frames even with portable inputs", () => {
  for (const [feature, { plan, supported, sql }] of Object.entries(windowScenarios)) {
    for (const [name, renderer] of [
      ["postgres", Pg.Renderer.make()], ["mysql", My.Renderer.make()], ["sqlite", Sq.Renderer.make()]
    ] as const) {
      const render = () => renderer.render(plan as never)
      if (supported[name]) expect(render().sql).toBe(sql)
      else expect(render).toThrow(expect.objectContaining({ feature }))
    }
  }
  const ranked = Q.select({
    n: Sq.Function.over(count, {
      orderBy: [{ value: entries.label }], frame: { unit: "range", start: { preceding: 2 } }
    })
  }).pipe(Q.from(entries), Q.with("ranked"))
  const nested = Q.select({ n: ranked.n }).pipe(Q.from(ranked))
  expect(() => Pg.Renderer.make().render(nested as never)).toThrow("SQLite window frame")
})
