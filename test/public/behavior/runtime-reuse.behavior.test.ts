import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Query, Selection, Statement, Table } from "#standard"
import * as Pg from "#postgres"

const users = Table.make("users", { id: Column.int(), name: Column.text() })

test("detached pipes keep the receiver of frozen plans, expressions and renderer templates", () => {
  const statement = Statement.make({ id: users.id }, ({ id }) =>
    Query.select({ id: users.id }).pipe(Query.from(users), Query.where(Query.eq(users.id, id))))
  const literal = Object.freeze(Query.literal(7))
  const literalPipe = literal.pipe
  expect(Object.is(literalPipe(value => value), literal)).toBe(true)
  const plan = statement.plan
  const original = plan.pipe
  Object.freeze(plan)
  expect(original).toBe(plan.pipe)
  expect(Object.is(original(value => value), plan)).toBe(true)
  const renderer = Pg.Renderer.make()
  const compiled = Pg.Compiler.compile(statement, {
    dialect: "postgres",
    render(template) {
      const pipe = template.pipe
      expect(Object.is(pipe(value => value), template)).toBe(true)
      return renderer.render(template)
    }
  })
  expect(compiled.bind({ id: 7 }).params).toEqual([7])
})

test("binding only named inputs preserves SQL order and reads each current value once", () => {
  const statement = Statement.make({ id: users.id, name: users.name }, ({ id, name }) =>
    Query.select({ name, id }).pipe(Query.from(users)))
  const compiled = Pg.Compiler.compile(statement)
  let next = 0
  const input = { get id() { return ++next }, name: "Ada" }
  Object.defineProperty(input, "id", { enumerable: false })
  const first = compiled.bind(input)
  expect(first.params).toEqual(["Ada", 1])
  Object.assign(first.params, { 0: "changed" })
  expect(compiled.bind(input).params).toEqual(["Ada", 2])
  expect(() => compiled.bind(Object.create(input))).toThrow(/missing/)
  expect(next).toBe(2)
})

test("cached renders isolate flat paths and optional group presence markers", () => {
  const peer = Table.alias(users, "peer")
  const plan = Query.select({
    key: users.id, peer: Selection.optional(peer.id, { name: peer.name })
  }).pipe(Query.from(users), Query.leftJoin(peer, Query.eq(users.id, peer.id)))
  const { render } = Pg.Renderer.make()
  const expected = render(plan).projections
  expect(expected.some(p => p.presence)).toBe(true)
  for (let i = 0; i < 3; i++) {
    const { projections } = render(plan)
    expect(projections).toEqual(expected)
    Object.assign(projections[0]!.path, { 0: "changed" })
    Object.assign(projections.find(p => p.presence)!, { presence: false })
  }
})

test("a successful literal check never admits a different value in a later row", () => {
  const items = Table.make("items", {
    id: Column.int(), label: Column.text().pipe(Column.exactStringEquality), active: Column.boolean()
  })
  const select = Query.select({ id: items.id, label: items.label, active: items.active }).pipe(Query.from(items))
  const valid = { id: 0, label: "Ada", active: false } as const
  for (const [predicate, invalid] of [
    [Query.eq(items.id, 0), { ...valid, id: 1 }],
    [Query.eq(items.label, "Ada"), { ...valid, label: "ADA" }],
    [Query.eq(items.active, false), { ...valid, active: true }]
  ] as const) {
    const query = Pg.Compiler.compile(select.pipe(Query.where(predicate))).bind()
    const { projection } = query
    expect(projection.decode(query, valid)).toEqual(valid)
    expect(() => projection.decodeRows(query, [valid, invalid])).toThrow()
    expect(Schema.is(projection.schema)(invalid)).toBe(false)
    expect(projection.decodeRows(query, [valid, valid])).toEqual([valid, valid])
  }
})
