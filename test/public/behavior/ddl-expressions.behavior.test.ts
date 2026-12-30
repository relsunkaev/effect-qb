import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Cast, Column as C, Function as F, Query as Q, Statement, Table as T, Type } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Lite from "effect-qb/sqlite"
import * as Vector from "effect-qb/postgres/vector"
import { ddlScenarios } from "../conformance/ddl.js"

const n = Q.column("n", Type.int())
const other = T.make("other", { n: C.int() })
const scalar = Q.scalar(Q.select({ one: Q.literal(1) }))
const window = Q.lag(Q.literal(1), { spec: { orderBy: [{ value: Q.literal(1) }] } })

test("DDL rejects row dependencies in defaults and query-only constructs in all computed fields", () => {
  expect(() => C.int().pipe(C.default(other.n))).toThrow("column references")
  expect(() => C.int().pipe(C.default(Q.add(n, 1)))).toThrow("column references")
  expect(() => C.int().pipe(C.default(C.int()))).toThrow("unbound column")
  expect(() => C.int().pipe(C.default(Q.literal(null)))).toThrow("NOT NULL")
  expect(() => C.int().pipe(C.nullable, C.default(Q.literal(null)))).not.toThrow()
  for (const modifier of [C.default, My.Column.default, C.generated]) {
    expect(() => C.int().pipe(modifier(Q.count(1)))).toThrow("scalar")
    expect(() => C.int().pipe(modifier(window))).toThrow("scalar")
    expect(() => C.int().pipe(modifier(F.coalesce(scalar, 0)))).toThrow("subquery")
    expect(() => Statement.make({ n: C.int() }, ({ n }) => {
      C.int().pipe(modifier(Q.add(n, 1)))
      return Q.select({ n })
    })).toThrow("unbound statement parameters")
  }
  expect(() => C.int().pipe(C.default(Q.literal(1)), C.generated(Q.literal(2)))).toThrow("default")
  expect(() => C.int().pipe(C.generated(Q.literal(2)), C.default(Q.literal(1)))).toThrow("generated")
})

test("generated columns validate ownership, storage and immutability", () => {
  const archive = T.make("current", { n: C.int() }, "archive")
  const build = (value: typeof n) => T.make("current", { n: C.int(), m: C.int().pipe(C.generated(value)) })
  expect(() => build(other.n)).toThrow("foreign column")
  expect(() => build(archive.n)).toThrow("foreign schema")
  expect(() => build(Q.column("missing", Type.int()))).toThrow("unknown column")
  expect(() => build(Q.column("n", Type.text()))).toThrow("column type mismatch")
  expect(() => Pg.Column.timestamptz().pipe(C.generated(Pg.Function.now()))).toThrow("immutable")
  expect(() => C.uuid().pipe(C.generated(Pg.Function.uuidGenerateV4()))).toThrow("immutable")
  expect(() => Pg.Column.timestamptz().pipe(C.default(Pg.Function.now()))).not.toThrow()
  expect(() => T.make("current", { n: C.int(), m: C.int().pipe(C.generated(archive.n)) }, "archive")).not.toThrow()
  expect(() => T.make("current", { n: C.int(), m: C.int().pipe(C.generated(Pg.SchemaExpression.fromSql('"n" + 1'))) })).not.toThrow()
})

test("attaching a schema keeps previously validated row-local names", () => {
  const source = T.make("records", { n: C.int() })
  const base = T.make("records", {
    n: C.int(), computed: C.int().pipe(C.generated(source.n))
  }).pipe(T.option({ kind: "check", name: "positive", predicate: Q.gt(source.n, 0) }))
  const app = Pg.Schema.make("app")
  expect(Pg.Renderer.make().render(Q.createTable(app.withSchema(base))).sql).toBe(
    'create table "app"."records" ("n" int not null, "computed" int generated always as ("n") stored not null, constraint "positive" check (("n" > 0)))'
  )
})

test("the complete dependency graph is checked before rendering", () => {
  const generated = (key: string) => C.int().pipe(C.generated(Q.add(Q.column(key, Type.int()), 1)))
  expect(() => T.make("cycle", { n: generated("n") })).toThrow("Circular column dependency")
  expect(() => T.make("cycle", { n: generated("m"), m: generated("k"), k: generated("n") })).toThrow("Circular column dependency")
  const fields = { n: C.int(), k: generated("m"), m: generated("n") }
  expect(() => T.orderedFields(fields, ["n", "m", "k"])).toThrow("order")
  expect(T.orderedFields(fields, ["n", "k", "m"])).toBe(fields)
  const forward = Q.createTable(T.make("computed", fields))
  expect(() => Pg.Renderer.make().render(forward)).toThrow("generated columns")
  expect(() => My.Renderer.make().render(forward)).toThrow("forward references")
  expect(() => T.make("invalid", {
    n: C.int(), m: C.int().pipe(My.Column.default(Q.column("k", Type.int()))), k: generated("n")
  })).toThrow("later computed column")
  expect(() => T.make("invalid", { n: C.int().pipe(My.Column.default(n)) })).toThrow("Circular column dependency")
})

test("MySQL distinguishes literal defaults from required expression defaults", () => {
  const source = C.text().pipe(C.default(Q.literal("initial")))
  const copy = C.text().pipe(C.generated(Q.column("source", Type.text())))
  const later = Q.createTable(T.make("later", { copy, source }))
  expect(() => My.Renderer.make().render(later)).toThrow("forward references")
  expect(() => Pg.Renderer.make().render(later)).not.toThrow()
  const earlier = Q.createTable(T.make("earlier", { source, copy }))
  expect(My.Renderer.make().render(earlier).sql).toContain("default ('initial')")
  const literal = Q.createTable(T.make("numbers", {
    copy: C.int().pipe(C.generated(n)), n: C.int().pipe(C.default(Q.literal(1)))
  }))
  expect(My.Renderer.make().render(literal).sql).toContain("default 1")
})

test("raw CHECK requires a local Boolean, including nullable predicates", () => {
  const t = T.make("checked", { n: C.int(), enabled: C.boolean().pipe(C.nullable) })
  const check = (predicate: typeof t.enabled) => t.pipe(T.option({ kind: "check", name: "ok", predicate }))
  expect(() => check(Q.literal(1))).toThrow("Boolean")
  expect(() => check(Q.gt(other.n, 1))).toThrow("foreign column")
  expect(() => check(Q.eq(scalar, 1))).toThrow("subquery")
  expect(() => check(Q.gt(Q.count(1), 0))).toThrow("scalar")
  expect(() => check(Q.eq(Q.column("absent", Type.int()), 1))).toThrow("unknown column")
  const renderer = My.Renderer.make()
  expect(renderer.render(Q.createTable(check(t.enabled))).sql).toContain("check ((`enabled`) <> 0)")
  expect(renderer.render(Q.createTable(check(F.coalesce(t.enabled, true)))).sql).toContain("check ((coalesce(`enabled`, true)) <> 0)")
  expect(renderer.render(Q.createTable(check(Q.literal(null)))).sql).toContain("check (null <> 0)")
})

test("SQLite computes forward and backward dependencies, expression defaults and nullable checks", () => {
  using db = new Database(":memory:")
  const renderer = Lite.Renderer.make()
  for (const [table, plan] of [
    ["qb_ddl_forward", ddlScenarios.forwardGenerated.plan],
    ["qb_ddl_chain", ddlScenarios.chainedGenerated.plan]
  ] as const) {
    db.exec(renderer.render(plan).sql)
    db.exec(`insert into ${table} (n) values (7)`)
    expect(db.query(`select m, k from ${table}`).get()).toEqual({ m: 7, k: 7 })
  }
  const t = T.make("checked", {
    answer: C.int().pipe(C.default(Q.add(40, 2))), enabled: C.boolean().pipe(C.nullable)
  })
  const plan = Q.createTable(t.pipe(T.option({ kind: "check", name: "enabled", predicate: t.enabled })))
  db.exec(renderer.render(plan).sql)
  db.exec("insert into checked default values")
  expect(db.query("select * from checked").get()).toEqual({ answer: 42, enabled: null })
  expect(() => db.exec("insert into checked (enabled) values (false)")).toThrow("CHECK constraint failed")
})

test("replacing a default drops superseded dependencies and SQL requirements", () => {
  const fresh = "fc2b5c3b-3612-4342-8752-c48b804a6267"
  const definition = T.make("replaced", {
    id: C.uuid().pipe(C.default(Pg.Function.uuidGenerateV4()), C.default(Q.literal(fresh))),
    m: C.int().pipe(My.Column.default(n), C.default(Q.literal(7)))
  })
  const plan = Q.createTable(definition)
  expect(Q.analyze(plan).requirements).toEqual([])
  expect(Q.analyze(plan).extensions).toEqual([])
  const rendered = Lite.Renderer.make().render(plan)
  expect(rendered.params).toEqual([])
  using db = new Database(":memory:")
  db.exec(rendered.sql)
  db.exec("insert into replaced default values")
  expect(db.query("select * from replaced").get()).toEqual({ id: fresh, m: 7 })
})

test("pulled extension defaults retain the target type and SQL nullability", () => {
  const embedding = Vector.make("select").column()
  const target = Pg.Type.custom('"select".vector')
  const serialized = Q.literal("[1,2,3]")
  const create = (type: typeof target) => Q.createTable(T.make("items", {
    flexible: embedding.pipe(C.nullable, C.default(serialized.pipe(Cast.to(type))))
  }))
  const renderer = Pg.Renderer.make()
  expect(renderer.render(create(target)).sql).toContain(`"flexible" "select".vector default cast('[1,2,3]' as "select".vector)`)
  expect(() => renderer.render(create(Pg.Type.custom("other.vector")))).toThrow("assignment")
  expect(() => embedding.pipe(C.default(Q.literal(null).pipe(Cast.to(target))))).toThrow("NOT NULL")
})
