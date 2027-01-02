import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Projection, Query, Renderer, Statement, Table } from "#standard"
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
  for (let i = 0; i < 3; i++) {
    expect(() => renderer.render(template.plan as never)).toThrow(/Unbound statement parameter/)
  }
})

test("repeated renders isolate parameters and nested projections across dialects", () => {
  const plan = Query.select({ user: { key: users.id } }).pipe(
    Query.from(users), Query.where(Query.eq(users.id, 7)), Query.limit(10), Query.offset(2)
  )
  for (const renderer of [Renderer.make(), Pg.Renderer.make(), My.Renderer.make(), Sq.Renderer.make()]) {
    const expected = renderer.render(plan)
    for (let i = 0; i < 4; i++) {
      const result = renderer.render(plan)
      expect(result.sql).toBe(expected.sql)
      expect(result.params).toEqual([7, 10, 2])
      expect(result.projections).toEqual([{ path: ["user", "key"], alias: "user__key" }])
      Object.assign(result.params, { 0: 42 })
      Object.assign(result.projections[0]!, { alias: "changed" })
      Object.assign(result.projections[0]!.path, { 0: "changed" })
    }
  }
  const report = Query.analyze(plan)
  expect(report.parameters).toBe(3)
  expect(report.dependencies.map(column => column.column)).toEqual(["id", "id"])
  expect(report.tables.map(table => table.name)).toEqual(["users"])
})

test("rendering always reevaluates dynamic names, mappings and mutable literals", () => {
  let version = 0
  const app = Pg.Schema.make("app", { casing: { tables: name => name + version } })
  const items = app.table("item", { id: Column.int() })
  const named = Query.select({ id: items.id }).pipe(Query.from(items))
  const mapped = Table.make("mapped", {
    id: Column.int().pipe(Column.driverValueMapping({ toDriver: n => Number(n) + version }))
  })
  const byId = Query.select({ id: mapped.id }).pipe(Query.from(mapped), Query.where(Query.eq(mapped.id, 1)))
  const query = Query.select({ id: users.id }).pipe(Query.from(users), Query.where(Query.eq(users.id, 1)))
  const renderer = Pg.Renderer.make()
  const override = Pg.Renderer.make({ valueMappings: { number: { toDriver: n => Number(n) + version } } })
  const cased = renderer.withCasing({ columns: name => name + version })
  const date = new Date("2026-01-01T00:00:00Z")
  const literal = Query.select({ value: Query.literal(date) })
  for (; version < 4; version++) {
    expect(renderer.render(named).sql).toContain("item" + version)
    expect(renderer.render(byId).params).toEqual([1 + version])
    expect(override.render(query).params).toEqual([1 + version])
    expect(cased.render(query).sql).toContain("id" + version)
    date.setUTCDate(1 + version)
    expect(renderer.render(literal).params).toEqual(Pg.Renderer.make().render(literal).params)
  }
  date.setTime(NaN)
  expect(() => renderer.render(literal)).toThrow("Expected a valid Date value")
})

test("each run of a prepared Effect binds the current input before calling the driver", () => {
  const statement = Statement.make({ id: users.id }, ({ id }) => Query.select({ id }))
  const calls: unknown[] = []
  const db = Pg.Executor.make({ driver: Pg.Executor.driver(({ params }) => {
    const id = params[0]
    calls.push(id)
    Object.assign(params, { 0: -1 })
    return Effect.succeed([{ id }])
  }) })
  const input = { id: 1 }
  const prepared = db.prepare(statement)
  const execute = prepared.execute(input)
  const result = prepared.executeResult(input)
  expect(calls).toEqual([])
  expect(Effect.runSync(execute)).toEqual([{ id: 1 }])
  input.id = 2 ** 53
  expect(Effect.runSync(Effect.result(execute))).toMatchObject({ _tag: "Failure", failure: { _tag: "ParameterEncodingError" } })
  input.id = 3
  expect(Effect.runSync(execute)).toEqual([{ id: 3 }])
  expect(Effect.runSync(result)).toEqual({ rows: [{ id: 3 }] })
  expect(calls).toEqual([1, 3, 3])
})

test("fresh joined selections retain bind order, aliases, quoting and boolean transport", () => {
  const manager = Table.alias(users, "manager")
  for (const { make } of [Renderer, Pg.Renderer, My.Renderer, Sq.Renderer]) {
    const renderer = make()
    // An explicit mapping object uses the full renderer without overriding any codec.
    const reference = make({ valueMappings: {} })
    for (const id of [3, 0, -1]) {
      const plan = Query.select({
        ['user"`id']: users.id,
        supervisor: { id: manager.id, name: manager.name }
      }).pipe(
        Query.from(users),
        Query.leftJoin(manager, Query.and(Query.eq(manager.id, users.id), Query.gt(manager.id, id))),
        Query.where(Query.or(Query.in(users.id, id, id + 1), Query.eq(users.active, id > 0))),
        Query.where(Query.and(Query.like(users.name, "a%"), Query.between(users.id, id - 1, id + 2))),
        Query.orderBy(manager.name, "desc"), Query.limit(5), Query.offset(1)
      )
      const expected = reference.render(plan)
      for (let i = 0; i < 3; i++) {
        const actual = renderer.render(plan)
        expect(actual.sql).toBe(expected.sql)
        expect(actual.params).toEqual(expected.params)
        expect(actual.projections).toEqual(expected.projections)
      }
    }
  }
})

test("fresh selections preserve getter order and inherited and reserved field names", () => {
  const reads: string[] = []
  class Fields {
    get label() {
      reads.push("label")
      return users.name
    }
  }
  const fields = Object.assign(new Fields(), {
    nested: { get key() { reads.push("key"); return users.id } },
    constructor: users.active
  })
  Object.defineProperty(fields, "__proto__", { value: users.id })
  const plan = Query.select(fields).pipe(Query.from(users))
  expect(reads).toEqual(["label", "key"])
  const result = Pg.Renderer.make().render(plan)
  expect(result.projections.map(field => field.path)).toEqual([
    ["nested", "key"], ["constructor"], ["__proto__"], ["label"]
  ])
  expect(reads).toEqual(["label", "key"])
})

test("fresh compilation keeps predicate facts, join nullability and paths local", () => {
  const peer = Table.alias(users, "peer")
  const lookup = (id: number) => Query.select({ id: users.id, peer: { name: peer.name } }).pipe(
    Query.from(users), Query.leftJoin(peer, Query.eq(users.id, peer.id)),
    Query.where(Query.eq(users.id, id)), Query.orderBy(users.id), Query.limit(1)
  )
  const first = lookup(1)
  const required = lookup(2).pipe(Query.where(Query.isNotNull(peer.name)))
  const one = Pg.Compiler.compile(first).bind()
  const two = Pg.Compiler.compile(required).bind()
  expect(one.analysis).toEqual(Query.analyze(first))
  expect(two.analysis).toEqual(Query.analyze(required))
  expect(one.projection.columns.map(c => c.nullability)).toEqual(["never", "maybe"])
  expect(two.projection.columns.map(c => c.nullability)).toEqual(["never", "never"])
  const reordered = { ...one, projections: [
    { alias: "label", path: ["peer", "name"] }, { alias: "key", path: ["id"] }
  ] }
  expect(one.projection.decode(reordered, { key: 1, label: null })).toEqual({ id: 1, peer: { name: null } })
  expect(() => two.projection.decode(two, { id: 2, peer__name: null })).toThrow()
  expect(() => one.projection.decode(one, { id: 2, peer__name: "test" })).toThrow()
  expect(one.projection.decode(one, { id: 1, peer__name: "test" })).toEqual({ id: 1, peer: { name: "test" } })
  const wrong = { ...one, projections: [{ alias: "id", path: ["id"] }, { alias: "other", path: ["id"] }] }
  expect(() => one.projection.decodeRows(wrong, [])).toThrow("Duplicate projection path")
})

test("compilation validates flattened aliases and preserves distinct paths with the same spelling", () => {
  const collision = Query.select({ a__b: users.id, a: { b: users.name } }).pipe(Query.from(users))
  expect(() => Pg.Compiler.compile(collision)).toThrow("Duplicate projection alias")
  const plan = Query.select({ "a.b": users.id, a: { b: users.name } }).pipe(Query.from(users))
  const bound = Pg.Compiler.compile(plan).bind()
  expect(bound.projection.decode(bound, { "a.b": 3, a__b: "three" })).toEqual({ "a.b": 3, a: { b: "three" } })
})

test("writes without returning keep empty row schemas and reject unexpected layouts", () => {
  const insert = Query.insert(users, { id: 1, name: "test", active: true, code: "abc" })
  const update = Query.update(users, { active: false }).pipe(Query.where(Query.eq(users.id, 1)))
  for (const query of [Pg.Compiler.compile(insert).bind(), Pg.Compiler.compile(update).bind()]) {
    expect(query.projection.columns).toEqual([])
    expect(query.projection.schema).toBe(Query.resultSchema(query.plan))
    expect(query.projection.decodeRows(query, [{ ignored: 1 }])).toEqual([{}])
    const extra = { ...query, projections: [{ alias: "id", path: ["id"] }] }
    expect(() => query.projection.decodeRows(extra, [])).toThrow("count")
  }
  const returning = Pg.Compiler.compile(update.pipe(Query.returning({ id: users.id }))).bind()
  expect(returning.projection.decode(returning, { id: 1 })).toEqual({ id: 1 })
})

test("compiled reads retain complete immutable analysis across dialects and scopes", () => {
  const items = Table.make("items", { key: Column.int().pipe(Column.primaryKey), label: Column.text() })
  const peer = Table.alias(items, "p")
  const read = Query.select({ key: items.key }).pipe(
    Query.from(items), Query.where(Query.between(items.key, 2, 5)), Query.orderBy(items.key)
  )
  const joined = Query.select({ key: items.key, other: { label: peer.label } }).pipe(
    Query.from(items), Query.innerJoin(peer, Query.eq(items.key, peer.key)),
    Query.where(Query.or(Query.in(peer.key, 3, 5), Query.eq(items.label, "x"))),
    Query.orderBy(peer.label), Query.limit(3), Query.offset(1)
  )
  for (const query of [Pg.Compiler.compile(joined), My.Compiler.compile(joined), Sq.Compiler.compile(joined)]) {
    expect(query.analysis).toEqual(Query.analyze(joined))
    expect(query.analysis.reads).toEqual(["items"])
    expect(query.analysis.deterministicOrdering).toBe(false)
    expect(query.analysis.parameters).toBe(5)
    expect(query.bind().analysis).toBe(query.analysis)
    for (const value of [query.analysis, query.analysis.tables, query.analysis.tables[0],
      query.analysis.dialects, query.analysis.dependencies, query.analysis.dependencies[0]]) {
      expect(Object.isFrozen(value)).toBe(true)
    }
  }
  expect(Pg.Compiler.compile(read).analysis.deterministicOrdering).toBe(true)
  const pg = Pg.Schema.make("audit").table("entry", { id: Column.int() })
  const scoped = Query.select({ id: pg.id }).pipe(Query.from(pg))
  expect(Pg.Compiler.compile(scoped).analysis).toEqual(Query.analyze(scoped))
})

test("compiled updates preserve write scope, filter policy and binding order", () => {
  const target = Table.alias(users, "u")
  const update = Query.update(target, { active: false, name: target.name })
  const filtered = update.pipe(Query.where(Query.between(target.id, 2, 7)), Query.where(Query.neq(target.name, "x")))
  const all = update.pipe(Query.where(Query.or(Query.eq(target.id, 1), Query.neq(target.id, 1))))
  for (const plan of [filtered, update, all, all.pipe(Query.allowAllRows)]) {
    const expected = Query.analyze(plan)
    for (const engine of [Pg, My, Sq]) {
      const bound = engine.Compiler.compile(plan).bind()
      const reference = engine.Renderer.make({ valueMappings: {} }).render(plan)
      expect(bound.analysis).toEqual(expected)
      expect(bound.sql).toBe(reference.sql)
      expect(bound.params).toEqual(reference.params)
      expect(bound.analysis.writes).toEqual(["users"])
      expect(bound.analysis.capabilities).toEqual(["write"])
      expect(Object.isFrozen(bound.analysis.writes)).toBe(true)
      for (const mutation of bound.analysis.unboundedMutations) {
        expect(Object.isFrozen(mutation)).toBe(true)
        expect(Object.isFrozen(mutation.tables)).toBe(true)
      }
    }
  }
  expect(Pg.Compiler.compile(filtered).analysis.dependencies.map(d => d.column)).toEqual(["name", "id", "name"])
  expect(Pg.Compiler.compile(filtered).bind().params).toEqual([2, 7, "x"])
  expect(Sq.Compiler.compile(filtered).bind().params).toEqual([0, 2, 7, "x"])
  expect(Pg.Compiler.compile(all).analysis.unboundedMutations).toEqual([{ statement: "update", tables: ["users"] }])
})

test("returning columns preserve dependency order and the current update's predicate", () => {
  const byId = (id: number) => Query.update(users, { name: users.name }).pipe(
    Query.where(Query.eq(users.id, id)), Query.returning({ row: { key: users.id, label: users.name } })
  )
  for (const engine of [Pg, Sq]) {
    const first = engine.Compiler.compile(byId(1)).bind()
    const plan = byId(2)
    const next = engine.Compiler.compile(plan).bind()
    expect(next.analysis).toEqual(Query.analyze(plan))
    expect(next.analysis.dependencies.map(d => d.column)).toEqual(["id", "name", "name", "id"])
    expect(next.analysis.requirements).toEqual(["returning"])
    expect(next.analysis.dialects).toEqual(["postgres", "sqlite"])
    const row = { row__key: 2, row__label: "other" }
    expect(next.projection.decode(next, row)).toEqual({ row: { key: 2, label: "other" } })
    expect(() => first.projection.decode(first, row)).toThrow()
  }
  expect(() => My.Compiler.compile(byId(1) as never)).toThrow(/returning/i)
})

test("sparse updates read each declared field once, including hidden getters", () => {
  const reads: string[] = []
  const values = new Proxy(Object.defineProperty({ name: "new" }, "active", { get: () => true }), {
    get(target, name, receiver) {
      if (typeof name === "string") reads.push(name)
      return Reflect.get(target, name, receiver)
    }
  })
  const update = Query.update(users, values).pipe(Query.where(Query.eq(users.id, 1)))
  const bound = Pg.Compiler.compile(update).bind()
  expect(reads).toEqual(["name", "id", "active", "code"])
  expect(bound.sql).toContain('set "name" = $1, "active" = true')
  expect(bound.params).toEqual(["new", 1])
})

test("first-row decoding respects the declared text equality contract", () => {
  const query = Pg.Compiler.compile(Query.select({ label: users.name }).pipe(
    Query.from(users), Query.where(Query.eq(users.name, "Ada"))
  )).bind()
  // The database collation may match a different spelling.
  const row = { label: "ADA" }
  expect(query.projection.decode(query, row)).toEqual(row)
  expect(Schema.is(query.projection.schema)(row)).toBe(true)
})

test("first-row decoding and public schemas enforce the same literal filters after mapping", () => {
  const users = Table.make("exact_names", {
    id: Column.int(), name: Column.text().pipe(Column.exactStringEquality), active: Column.boolean()
  })
  const read = Query.select({ key: users.id, label: users.name, active: users.active }).pipe(
    Query.from(users),
    Query.where(Query.in(users.id, 1, 2, 3)),
    Query.where(Query.neq(users.id, 2)),
    Query.where(Query.eq(users.name, "Ada")),
    Query.where(Query.eq(users.active, true))
  )
  const query = Pg.Compiler.compile(read).bind()
  const { projection } = query
  const good = { key: 3, label: "Ada", active: true }
  expect(projection.decode(query, { ...good, key: "3", active: 1 })).toEqual(good)
  const columns = projection.columns
  const key = columns[0]!.resultSchema
  expect(key).toBe(columns[0]!.resultSchema)
  expect(projection.schema).toBe(Query.resultSchema(read))
  for (const id of [0, 1, 2, 3, 4]) {
    const row = { ...good, key: id }
    const allowed = id === 1 || id === 3
    expect(Schema.is(key)(id)).toBe(allowed)
    expect(Schema.is(projection.schema)(row)).toBe(allowed)
    if (allowed) expect(projection.decode(query, row)).toEqual(row)
    else expect(() => projection.decode(query, row)).toThrow()
  }
  expect(() => projection.decode(query, { ...good, active: false })).toThrow()
  expect(() => projection.decode(query, { ...good, label: "ADA" })).toThrow()
  try {
    projection.decodeRows(query, [good], {
      rowOffset: 17, valueMappings: { text: { fromDriver: () => "other" } }
    })
    throw new Error("Expected a rejected driver mapping")
  } catch (error) {
    expect(error).toMatchObject({
      _tag: "RowDecodeError", stage: "schema", rowIndex: 17, projection: { alias: "label", path: ["label"] },
      query: { sql: query.sql, params: query.params }
    })
  }
})

test("frozen plans and their refinements keep independent row checks", () => {
  for (const compileFirst of [false, true]) {
    const plan = Query.select({ id: users.id, label: users.name }).pipe(
      Query.from(users), Query.where(Query.in(users.id, 1, 2))
    )
    const before = compileFirst ? Projection.compile(plan) : undefined
    for (const key of Object.getOwnPropertySymbols(plan)) Object.freeze(Reflect.get(plan, key))
    Object.freeze(plan)
    const query = Pg.Compiler.compile(plan).bind()
    const narrowed = Pg.Compiler.compile(plan.pipe(Query.where(Query.eq(users.id, 1)))).bind()
    const row = { id: 2, label: "two" }
    expect(query.projection).toBe(before ?? Projection.compile(plan))
    expect(query.projection.decode(query, row)).toEqual(row)
    expect(() => narrowed.projection.decode(narrowed, row)).toThrow()
    expect(Schema.is(query.projection.schema)(row)).toBe(true)
    expect(Schema.is(narrowed.projection.schema)(row)).toBe(false)
  }
})

test("one equality narrows every matching alias without changing later reads", () => {
  const select = Query.select({
    key: users.id, nested: { copy: users.id }, label: users.name
  }).pipe(Query.from(users))
  const byId = select.pipe(Query.where(Query.eq(users.id, 7)))
  const bound = Pg.Compiler.compile(byId).bind()
  const { projection } = bound
  const valid = { key: 7, nested__copy: 7, label: "Ada" }
  expect(projection.decode(bound, valid)).toEqual({ key: 7, nested: { copy: 7 }, label: "Ada" })
  for (const key of ["key", "nested__copy"]) {
    expect(() => projection.decode(bound, { ...valid, [key]: 9 })).toThrow()
  }
  for (const column of projection.columns.slice(0, 2)) {
    expect(Schema.is(column.resultSchema)(7)).toBe(true)
    expect(Schema.is(column.resultSchema)(9)).toBe(false)
  }
  const other = { key: 9, nested: { copy: 9 }, label: "Ada" }
  expect(Schema.is(projection.schema)(other)).toBe(false)
  expect(Schema.is(Query.resultSchema(select))(other)).toBe(true)
})

test("joined first rows keep optional, required and absent aliases separate", () => {
  const peer = Table.alias(users, 'peer."id"')
  const joined = Query.select({ id: users.id, peer: { id: peer.id, name: peer.name } }).pipe(
    Query.from(users), Query.leftJoin(peer, Query.eq(users.id, peer.id))
  )
  const optional = joined.pipe(Query.where(Query.gt(users.id, 0)), Query.orderBy(users.id), Query.limit(20))
  const absent = optional.pipe(Query.where(Query.isNull(peer.id)))
  const required = joined.pipe(Query.where(Query.gt(peer.id, 0)))
  const lookup = joined.pipe(Query.where(Query.eq(users.id, 3)))
  const missing = { id: 3, peer__id: null, peer__name: null }
  const present = { id: 3, peer__id: 3, peer__name: "Ada" }
  for (const plan of [optional, required, absent, joined, lookup, optional]) {
    const query = Pg.Compiler.compile(plan).bind()
    const projection = query.projection
    if (plan === lookup) expect(() => projection.decode(query, { ...missing, id: 4 })).toThrow()
    const mode = plan === absent ? "always" : plan === required ? "never" : "maybe"
    expect(projection.columns.map(column => column.nullability)).toEqual(["never", mode, mode])
    for (const row of [missing, present]) {
      const decoded = { id: row.id, peer: { id: row.peer__id, name: row.peer__name } }
      const allowed = row === missing ? plan !== required : plan !== absent
      expect(Schema.is(projection.schema)(decoded)).toBe(allowed)
      if (allowed) expect(projection.decode(query, row)).toEqual(decoded)
      else expect(() => projection.decode(query, row)).toThrow()
    }
  }
})

test("a joined column can become a filtered primary column and then optional again", () => {
  const posts = Table.make("articles", { id: Column.int(), title: Column.text() })
  const select = Query.select({ post: { id: posts.id, title: posts.title } })
  const joined = () => Pg.Compiler.compile(select.pipe(
    Query.from(users), Query.leftJoin(posts, Query.eq(users.id, posts.id)), Query.where(Query.gt(users.id, 0))
  )).bind()
  const missing = { post__id: null, post__title: null }
  const row = { post__id: 7, post__title: "Notes" }
  const first = joined()
  expect(first.projection.decode(first, missing)).toEqual({ post: { id: null, title: null } })
  for (const id of [7, 8]) {
    const query = Pg.Compiler.compile(select.pipe(Query.from(posts), Query.where(Query.eq(posts.id, id)))).bind()
    const valid = { ...row, post__id: id }
    const invalid = { ...row, post__id: id + 1 }
    expect(query.projection.decode(query, valid)).toEqual({ post: { id, title: "Notes" } })
    expect(() => query.projection.decode(query, invalid)).toThrow()
    expect(() => query.projection.decode(query, { ...valid, post__title: null })).toThrow()
    expect(Schema.is(query.projection.schema)({ post: { id: id + 1, title: "Notes" } })).toBe(false)
  }
  const last = joined()
  expect(last.projection.decode(last, row)).toEqual({ post: { id: 7, title: "Notes" } })
  expect(last.projection.decode(last, missing)).toEqual(first.projection.decode(first, missing))
})

test("compiled projection paths stay independent of mutable renderer output", () => {
  const first = () => Pg.Compiler.compile(Query.select({ nested: { id: users.id } }).pipe(Query.from(users))).bind()
  const query = first()
  Object.assign(query.projections[0]!.path, { 0: "changed" })
  expect(query.projection.columns[0]!.path).toEqual(["nested", "id"])
  const next = first()
  expect(next.projection.decode(next, { nested__id: 1 })).toEqual({ nested: { id: 1 } })
})

test("successive updates hide old values only for changed and generated columns", () => {
  const table = Table.make("versions", {
    id: Column.int(), version: Column.int(), derived: Column.int().pipe(Column.generated(Query.literal(1)))
  })
  const fields = { id: table.id, version: table.version, derived: table.derived }
  for (const change of [{ version: 2 }, { id: 2 }, { version: 3 }]) {
    const plan = Query.update(table, change).pipe(
      Query.where(Query.eq(table.id, 1)), Query.where(Query.eq(table.version, 1)),
      Query.where(Query.eq(table.derived, 1)), Query.returning(fields)
    )
    for (const engine of [Pg, Sq]) {
      const query = engine.Compiler.compile(plan).bind()
      const row = { id: 1, version: 1, ...change, derived: 2 }
      expect(query.analysis).toEqual(Query.analyze(plan))
      expect(query.projection.decode(query, row)).toEqual(row)
      expect(() => query.projection.decode(query, { ...row, id: 4, version: 4 })).toThrow()
    }
  }
})

test("a cached column still checks a different table with the same SQL name", () => {
  const other = Table.make("users", { id: Column.text() })
  for (const engine of [Pg, My, Sq]) {
    const plan = () => Query.select({ id: users.id }).pipe(Query.from(users))
    const first = engine.Compiler.compile(plan()).bind()
    const invalid = Query.select({ id: users.id }).pipe(Query.from(other))
    expect(() => engine.Compiler.compile(invalid as never)).toThrow(/does not belong/)
    expect(engine.Compiler.compile(plan()).bind().sql).toEqual(first.sql)
  }
})

test("hidden numeric keys keep the original UPDATE parameter order", () => {
  const counts = Table.make("counts", { first: Column.int(), "2": Column.int() })
  const input = Object.defineProperty({ first: 1 }, "2", { value: 2 })
  const query = Pg.Compiler.compile(Query.update(counts, input)).bind()
  expect(query.params).toEqual([2, 1])
})

test("literal inserts retain field checks and the dialect's SQL", () => {
  const t = Table.make("entries", { id: Column.int(), label: Column.text(), active: Column.boolean() })
  const insert = Query.insert(t, { active: true, label: "new", id: 7 })
  const missing = Query.insert(t, { id: 7 } as never)
  for (const engine of [Pg, My, Sq]) {
    const query = engine.Compiler.compile(insert).bind()
    const rendered = engine.Renderer.make({ valueMappings: {} }).render(insert)
    expect(query.sql).toBe(rendered.sql)
    expect(query.params).toEqual(rendered.params)
    expect(query.analysis).toEqual(Query.analyze(insert))
    expect(() => engine.Compiler.compile(missing as never)).toThrow(/Missing required insert columns/)
  }
})

test("native JSON still runs transforms and honors per-call driver overrides", () => {
  const data = Table.make("payloads", { item: Column.json(Schema.Struct({ n: Schema.NumberFromString })) })
  const plan = Query.select({ item: data.item }).pipe(Query.from(data))
  for (const engine of [Pg, My, Sq]) {
    const query = engine.Compiler.compile(plan).bind()
    const wire = { n: "2" }
    const row = { item: engine === Sq ? JSON.stringify(wire) : wire }
    expect(query.projection.decode(query, row)).toEqual({ item: { n: 2 } })
    expect(query.projection.decode(query, row, {
      valueMappings: { json: { fromDriver: () => ({ n: "3" }) } }
    })).toEqual({ item: { n: 3 } })
    expect(query.projection.decode(query, { item: { n: 4 } }, { driverMode: "normalized" })).toEqual({ item: { n: 4 } })
    expect(() => query.projection.decode(query, { item: { n: 5 } })).toThrow()
  }
})
