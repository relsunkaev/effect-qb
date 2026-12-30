import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Projection, Query, Statement, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Sq from "#sqlite"

const users = Table.make("users", {
  id: Column.int(),
  name: Column.text(),
  active: Column.boolean(),
  code: Column.text().pipe(Column.schema(Schema.String.check(Schema.isMaxLength(3))))
})

test("detached pipes and repeated inspection retain each original selection", () => {
  const fields = { value: users.id }
  const select = Query.select(fields)
  Object.assign(fields, { value: users.name })
  const pipe = select.pipe
  const literal = Query.literal(7)
  const literalPipe = literal.pipe
  expect(literalPipe(value => value)).toBe(literal)
  const read = pipe(Query.from(users))
  const report = Query.analyze(read)
  const filtered = read.pipe(Query.where(Query.eq(users.id, 7)))
  expect(Query.analyze(read)).toBe(report)
  expect(report.parameters).toBe(0)
  expect(Query.analyze(filtered).parameters).toBe(1)
  let visits = 0
  const visitor = { parameter() { visits++ } }
  Query.visit(filtered, visitor)
  Query.visit(filtered, visitor)
  expect(visits).toBe(2)
  expect(report.dependencies.map(dependency => dependency.source)).toEqual(["users"])
  expect(Pg.Renderer.make().render(filtered).params).toEqual([7])
})

test("inspection still applies dynamic table names on every call", () => {
  let prefix = "first_"
  const app = Pg.Schema.make("app", { casing: { tables: name => prefix + name } })
  const table = app.table("item", { id: Column.int() })
  const plan = Query.select({ id: table.id }).pipe(Query.from(table))
  expect(Query.analyze(plan).tables[0]?.physicalName).toBe("first_item")
  prefix = "second_"
  expect(Query.analyze(plan).tables[0]?.physicalName).toBe("second_item")
})

test("shared scalar codecs keep each predicate, alias and driver override local", () => {
  const forId = (id: number) => Query.select({ id: users.id, active: users.active, name: users.name })
    .pipe(Query.from(users), Query.where(Query.eq(users.id, id)))
  const first = forId(1)
  const second = forId(2)
  const schema = Query.resultSchema(first)
  const one = Pg.Compiler.compile(first).bind()
  const two = Pg.Compiler.compile(second).bind()
  const row = { id: 1, active: true, name: "one" }
  expect(one.projection.schema).toBe(schema)
  expect(one.projection.decode(one, row)).toEqual(row)
  expect(two.projection.decode(two, { ...row, id: "2", active: 1 })).toEqual({ ...row, id: 2 })
  expect(() => two.projection.decode(two, row)).toThrow()
  expect(one.projection.decode(one, row, {
    valueMappings: { text: { fromDriver: () => "mapped" } }
  })).toEqual({ ...row, name: "mapped" })
  expect(one.projection.decode(one, row)).toEqual(row)
  expect(Schema.is(schema)({ ...row, id: 2 })).toBe(false)
  const renamed = Query.select({ nested: { key: users.id } }).pipe(Query.from(users))
  const compiled = Projection.compile(renamed)
  expect(compiled.decode(Sq.Renderer.make().render(renamed), { nested__key: 3 })).toEqual({ nested: { key: 3 } })
})

test("fast scalar reads still reject unsafe integers, invalid refinements and missing aliases", () => {
  const read = Query.select({ id: users.id, code: users.code }).pipe(Query.from(users))
  const query = My.Compiler.compile(read).bind()
  for (const row of [{ id: 1.5, code: "x" }, { id: 2 ** 53, code: "x" }, { id: 1, code: "long" }, { id: 1 }]) {
    try {
      query.projection.decodeRows(query, [{ id: 2, code: "ok" }, row], { rowOffset: 5 })
      throw new Error("Expected a rejected row")
    } catch (error) {
      expect(error).toMatchObject({ _tag: "RowDecodeError", stage: "schema", rowIndex: 6 })
    }
  }
})

test("wrapped renderers still run, and unbound named inputs stay private to compilation", () => {
  const template = Statement.make({ id: users.id }, ({ id }) =>
    Query.select({ id }).pipe(Query.from(users), Query.where(Query.eq(users.id, id))))
  const renderer = Pg.Renderer.make()
  let calls = 0
  const compiled = Pg.Compiler.compile(template, {
    dialect: "postgres",
    render(plan) {
      calls++
      return renderer.render(plan)
    }
  })
  expect(compiled.bind({ id: 3 }).params).toEqual([3, 3])
  expect(compiled.bind({ id: 4 }).params).toEqual([4, 4])
  expect(() => compiled.bind({ id: 2 ** 53 })).toThrow()
  expect(calls).toBe(1)
  expect(() => renderer.render(template.plan as never)).toThrow(/Unbound statement parameter/)
})
