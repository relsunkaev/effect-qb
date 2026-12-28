import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Fragment, Function, Json, Query, Statement, Table, Type } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Sq from "#sqlite"

const numbers = Table.make("numbers", { id: Column.int() })
const above = Query.select({ id: numbers.id }).pipe(
  Query.from(numbers), Query.where(Query.gt(numbers.id, 5)), Query.with("above")
)
const subset = Query.select({ id: above.id }).pipe(Query.from(above))

const rows = ({ sql, params }: { sql: string, params: readonly unknown[] }) => {
  const db = new Database(":memory:")
  try {
    db.run("create table numbers(id int)")
    db.run("insert into numbers values(1),(6)")
    return db.query(sql).all(...params as (number | string)[])
  } finally {
    db.close()
  }
}

test("binds follow SQL order, including WITH and the outer projection", () => {
  const plan = Query.select({ value: Query.literal(42), id: above.id }).pipe(Query.from(above))
  const sqlite = Sq.Renderer.make().render(plan)
  expect(sqlite.params).toEqual([5, 42])
  expect(rows(sqlite)).toEqual([{ value: 42, id: 6 }])
  expect(My.Renderer.make().render(plan).params).toEqual([5, 42])
  const pg = Pg.Renderer.make().render(plan)
  expect(pg.params).toEqual([5, 42])
  expect(pg.sql).toContain('> $1)) select cast($2 as float8) as "value"')
})

test("nested expressions own their WITH list and inherit a CTE from an outer FROM", () => {
  const nested = Query.select({ id: numbers.id }).pipe(Query.from(numbers), Query.where(Query.exists(subset)))
  const shared = Query.select({ matching: Query.scalar(subset), id: above.id }).pipe(Query.from(above))
  const sqlite = Sq.Renderer.make()
  expect(rows(sqlite.render(nested))).toEqual([{ id: 1 }, { id: 6 }])
  expect(rows(sqlite.render(shared))).toEqual([{ matching: 6, id: 6 }])
  for (const renderer of [sqlite, Pg.Renderer.make(), My.Renderer.make()]) {
    const local = renderer.render(nested)
    expect(local.sql).toContain("where exists (with ")
    expect(local.params).toEqual([5])
    const outer = renderer.render(shared)
    expect(outer.sql).toStartWith("with ")
    expect(outer.sql.match(/with /g)).toHaveLength(1)
    expect(outer.params).toEqual([5])
  }
})

test("independent set operands may use the same local name for different CTEs", () => {
  const other = Query.select({ id: numbers.id }).pipe(
    Query.from(numbers), Query.where(Query.lt(numbers.id, 2)), Query.with("above")
  )
  const plan = Query.unionAll(subset, Query.select({ id: other.id }).pipe(Query.from(other)))
  expect(rows(Sq.Renderer.make().render(plan))).toEqual([{ id: 6 }, { id: 1 }])
  expect(Pg.Renderer.make().render(plan).params).toEqual([5, 2])
  expect(My.Renderer.make().render(plan).params).toEqual([5, 2])
})

test("PostgreSQL hoists a shared writable CTE once even for sibling subqueries", () => {
  const inserted = Query.insert(numbers, { id: 7 }).pipe(Query.returning({ id: numbers.id }), Query.with("added"))
  const read = Query.select({ id: inserted.id }).pipe(Query.from(inserted))
  const plan = Query.select({ before: Query.literal(9), a: Query.scalar(read), b: Query.scalar(read) })
  const rendered = Pg.Renderer.make().render(plan)
  expect(rendered.sql).toStartWith('with "added" as (insert into "numbers"')
  expect(rendered.sql.match(/insert into/g)).toHaveLength(1)
  expect(rendered.params).toEqual([7, 9])
})

test("repeated projections duplicate anonymous binds only, preserving quoted placeholders", () => {
  const fallback = Fragment.expression({
    dbType: Type.text(), schema: Schema.String, nullability: "never"
  })`coalesce(${Query.literal("ok")}, '? $1')`
  const plan = Query.select({ "price?$2": fallback })
  const options = { valueMappings: { text: { selectSql: (sql: string) => `coalesce(${sql}, ${sql})` } } }
  const sqlite = Sq.Renderer.make(options).render(plan)
  expect(sqlite.params).toEqual(["ok", "ok"])
  expect(rows(sqlite)).toEqual([{ "price?$2": "ok" }])
  expect(My.Renderer.make(options).render(plan).params).toEqual(["ok", "ok"])
  const pg = Pg.Renderer.make(options).render(plan)
  expect(pg.params).toEqual(["ok"])
  expect(pg.sql).toContain("coalesce($1, '? $1'), coalesce($1, '? $1')")
})

test("invalid SQL text cannot fabricate slots, while NUL in bound data remains data", () => {
  const renderer = Sq.Renderer.make()
  const suspicious = "\x001\x00"
  expect(renderer.render(Query.select({ value: Query.literal(suspicious) })).params).toEqual([suspicious])
  expect(() => renderer.render(Query.select({ [suspicious]: Query.literal(1) }))).toThrow("NUL")
  const expression = Fragment.expression({
    dbType: Type.text(), schema: Schema.String, nullability: "never"
  })`'\x001\x00'`
  expect(() => renderer.render(Query.select({ value: Query.literal(1), expression }))).toThrow("NUL")
})

test("typed PostgreSQL parameters retain qualified domains and portable array element casts", () => {
  const positive = Pg.domain("positive", Column.int(), (value) => Query.gt(value, 0))
  const statement = Statement.make({
    values: positive.column().pipe(Pg.Column.array()),
    blobs: Column.blob().pipe(Pg.Column.array())
  }, (fields) => Query.select(fields))
  const rendered = Pg.Compiler.compile(statement).bind({ values: [1], blobs: [new Uint8Array([2])] })
  expect(rendered.sql).toContain('cast($1 as "public"."positive"[])')
  expect(rendered.sql).toContain("cast($2 as bytea[])")
})

test("visible CTEs cannot silently capture an unqualified physical table", () => {
  const shadow = Query.select({ id: Query.literal(101) }).pipe(Query.with("numbers"))
  const lookup = Query.select({ id: numbers.id }).pipe(
    Query.from(numbers), Query.where(Query.gt(numbers.id, 99))
  )
  const plan = Query.select({ id: shadow.id, found: Query.exists(lookup) }).pipe(Query.from(shadow))
  for (const renderer of [Sq.Renderer.make(), Pg.Renderer.make(), My.Renderer.make()]) {
    expect(() => renderer.render(plan)).toThrow("shadows an unqualified table")
  }
  const upper = Query.select({ id: numbers.id }).pipe(Query.from(numbers), Query.with("NUMBERS"))
  const folded = Query.select({ id: upper.id }).pipe(Query.from(upper))
  expect(() => Sq.Renderer.make().render(folded)).toThrow("shadows an unqualified table")
  expect(Pg.Renderer.make().render(folded).sql).toContain('with "NUMBERS" as')
  const qualified = Pg.Schema.make("app").table("numbers", { id: Column.int() })
  const local = Query.select({ id: qualified.id }).pipe(Query.from(qualified), Query.with("numbers"))
  expect(Pg.Renderer.make().render(Query.select({ id: local.id }).pipe(Query.from(local))).sql)
    .toContain('from "app"."numbers"')
})

test("grouped PostgreSQL expressions reuse parameter positions without merging independent values", () => {
  const value = Function.add(numbers.id, 5)
  const plan = Query.select({ value, count: Function.count(numbers.id), other: Query.literal(5) }).pipe(
    Query.from(numbers), Query.groupBy(Function.add(numbers.id, 5))
  )
  const pg = Pg.Renderer.make().render(plan)
  expect(pg.params).toEqual([5, 5])
  expect(pg.sql).toContain('group by ("numbers"."id" + cast($1 as int))')
  const statement = Statement.make({ offset: numbers.id }, ({ offset }) => {
    const group = Function.add(numbers.id, offset)
    return Query.select({ group, count: Function.count(numbers.id) }).pipe(Query.from(numbers), Query.groupBy(group))
  })
  const compiled = Pg.Compiler.compile(statement).bind({ offset: 4 })
  expect(compiled.params).toEqual([4])
  expect(compiled.sql.match(/\$1/g)).toHaveLength(2)
  expect(Sq.Renderer.make().render(plan).params).toEqual([5, 5, 5])
})

test("mixed unnest expression inserts bind row values and preserve PostgreSQL bulk arrays for data", () => {
  const statement = Statement.make({ id: numbers.id }, ({ id }) =>
    Query.insert(numbers).pipe(Query.from(Query.unnest({ id: [id, Query.literal(7), 8, id] }, "seed")))
  )
  const sqlite = Sq.Compiler.compile(statement).bind({ id: 4 })
  expect(sqlite.params).toEqual([4, 7, 8, 4])
  expect(My.Compiler.compile(statement).bind({ id: 4 }).params).toEqual(sqlite.params)
  expect(Pg.Compiler.compile(statement).bind({ id: 4 }).params).toEqual(sqlite.params)
  const db = new Database(":memory:")
  try {
    db.run("create table numbers(id int)")
    db.query(sqlite.sql).run(...sqlite.params as number[])
    expect(db.query("select id from numbers order by rowid").all()).toEqual([
      { id: 4 }, { id: 7 }, { id: 8 }, { id: 4 }
    ])
  } finally {
    db.close()
  }
  const plain = Query.insert(numbers).pipe(Query.from(Query.unnest({ id: [1, 2, 3] }, "seed")))
  const rendered = Pg.Renderer.make().render(plain)
  expect(rendered.sql).toContain("select * from unnest(")
  expect(rendered.params).toEqual([[1, 2, 3]])
})

test("PostgreSQL projected literals keep numeric and timestamp types across CTEs", () => {
  const when = new Date("2025-04-01T00:00:00Z")
  const source = Query.select({ value: Query.literal(10.25), at: Query.literal(when) }).pipe(Query.with("sample"))
  const plan = Query.select({ value: source.value, at: source.at }).pipe(
    Query.from(source), Query.where(Query.gt(source.value, 9))
  )
  const rendered = Pg.Renderer.make().render(plan)
  expect(rendered.sql).toContain('select cast($1 as float8) as "value", cast($2 as timestamp) as "at"')
  expect(rendered.params).toEqual([10.25, when, 9])
})

test("parameter casts preserve PostgreSQL UUID, timestamp and quoted custom types", () => {
  const custom = Pg.Column.custom(Schema.String, Pg.Type.custom('"special"."quoted""type"'))
  const statement = Statement.make({ id: Column.uuid(), createdAt: Column.timestamp(), text: Column.text(), custom },
    (fields) => Query.select(fields))
  const rendered = Pg.Compiler.compile(statement)
  expect(rendered.sql).toContain("cast($1 as uuid)")
  expect(rendered.sql).toContain("cast($2 as timestamp)")
  expect(rendered.sql).toContain("cast($3 as text)")
  expect(rendered.sql).toContain('cast($4 as "special"."quoted""type")')
  const malformed = Pg.Column.custom(Schema.String, Pg.Type.custom("text) as x, (1"))
  const invalid = Statement.make({ x: malformed }, (fields) => Query.select(fields))
  expect(() => Pg.Compiler.compile(invalid)).toThrow("parameter type name")
})

test("driver SQL transforms apply once at the result boundary", () => {
  const renderer = Sq.Renderer.make({ valueMappings: { int: { selectSql: (sql) => `(${sql} + 100)` } } })
  expect(rows(renderer.render(subset))).toEqual([{ id: 106 }])
  const scalar = Query.select({ id: Query.scalar(subset) })
  expect(rows(renderer.render(scalar))).toEqual([{ id: 106 }])
  const union = Query.unionAll(subset, subset)
  expect(rows(renderer.render(union))).toEqual([{ id: 106 }, { id: 106 }])
  const insert = Query.insert(numbers).pipe(Query.from(subset))
  expect(renderer.render(insert).sql).not.toContain("+ 100")
})

test("numeric JSON literals retain their declared JSON representation", () => {
  const rendered = Pg.Renderer.make().render(Query.select({
    direct: Json.toJson(1), expression: Json.toJson(Query.literal(1))
  }))
  expect(rendered.sql).toBe('select cast($1 as json) as "direct", to_json(cast($2 as jsonb)) as "expression"')
  expect(rendered.params).toEqual(["1", "1"])
})
