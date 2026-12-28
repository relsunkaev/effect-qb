import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Casing, Cast, Check, Column, Json, Projection, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { diffDomains, renderDomain } from "../../../packages/database/src/internal/postgres-domain.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { discoverSourceSchema } from "../../../packages/database/src/internal/postgres-source-discovery.js"

const model = Pg.Metadata.fromDiscoveredValues
const empty = model([])
const app = Pg.Schema.make("app")
const render = Pg.Renderer.make().render

test("schema domains carry defaults and predicates exactly once, with independent column nullability", () => {
  const positive = app.domain("positive", Column.int().pipe(Column.default(Query.literal(1))),
    value => Query.gt(value, 0), { name: "gt_zero" })
  const table = app.table("items", {
    units: positive.column(),
    bonus: positive.column().pipe(Column.nullable)
  })
  const source = model([table, positive])
  expect(source.domains).toEqual([{
    kind: "domain", schemaName: "app", name: "positive", baseType: "int", managed: true, nullable: true,
    defaultSql: "1", checks: [{ name: "gt_zero", sql: "(VALUE > 0)" }]
  }])
  expect(source.tables[0]?.columns.map(({ nullable, hasDefault }) => [nullable, hasDefault])).toEqual([
    [false, false], [true, false]
  ])
  expect(table.units.metadata.hasDefault).toBe(true)
  expect(planPostgresSchemaDiff(source, empty).safeChanges.map(change => change.sql)).toEqual([
    'create schema if not exists "app"',
    'create domain "app"."positive" as int default 1 constraint "gt_zero" check ((VALUE > 0))',
    'create table "app"."items" ("units" "app"."positive" not null, "bonus" "app"."positive")'
  ])
  expect(render(Query.select({ units: Cast.to(2, positive.type()) })).sql).toBe('select cast($1 as "app"."positive") as "units"')
})

test("JSONB domain checks validate encoded JSON, keep the column codec and support JSON paths", () => {
  const payloadCodec = Schema.Struct({ quantity: Schema.NumberFromString })
  const payload = app.domain("event_payload", Pg.Column.jsonb(payloadCodec).pipe(Pg.Column.checkJsonSchema()))
  const events = app.table("events", { payload: payload.column() })
  const source = model([events])
  const check = source.domains?.[0]?.checks[0]
  expect(check?.name).toBe("event_payload_json_schema_check")
  expect(check?.sql).toContain('"jsonb_matches_schema"(')
  expect(check?.sql).toContain('"quantity":{"type":"string"}')
  expect(check?.sql).toEndWith("::json, VALUE)")
  expect(source.tables[0]?.options).toEqual([])
  expect(render(Query.insert(events, { payload: { quantity: 4 } }))).toMatchObject({
    sql: 'insert into "app"."events" ("payload") values (cast($1 as jsonb))',
    params: ['{"quantity":"4"}']
  })
  const projection = render(Query.select({
    count: events.payload.quantity,
    kind: Json.typeOf(events.payload),
    valid: Pg.Jsonb.matchesSchema(events.payload, true)
  }).pipe(Query.from(events)))
  expect(projection.sql).toContain('("events"."payload" -> $1)')
  expect(projection.sql).toContain('jsonb_typeof("events"."payload")')
  expect(projection.sql).toContain('"jsonb_matches_schema"($2::json, "events"."payload")')
  expect(projection.params).toEqual(["quantity", "true"])
})

test("casing and quoted schema, type and constraint names survive casts and DDL", () => {
  const scoped = Pg.Schema.make("AuditLog").pipe(Casing.withCasing({ schemas: "snake_case", types: "snake_case" }))
  const cases = scoped.domain("EventSize", Column.int())
  expect<string>(cases.qualifiedName()).toBe("audit_log.event_size")
  const quoted = Pg.Schema.make("tenant.a").domain('positive"amount', Column.int(), value => Query.gt(value, 0),
    { name: 'amount"check', notNull: true })
  expect(planPostgresSchemaDiff(model([quoted]), empty).changes.find(c => c.kind === "createDomain")?.sql).toBe(
    'create domain "tenant.a"."positive""amount" as int not null constraint "amount""check" check ((VALUE > 0))'
  )
  expect(render(Query.select({ amount: Cast.to(2, quoted.type()) })).sql)
    .toBe('select cast($1 as "tenant.a"."positive""amount") as "amount"')
})

test("nested domains keep the base Boolean family and decode casts with the column codec exactly once", () => {
  const flag = app.domain("flag", Column.boolean())
  const enabled = app.domain("enabled", flag.column(), value => value)
  expect(Pg.Metadata.toDomainModel(enabled).checks).toEqual([{ name: "enabled_check", sql: "VALUE" }])
  const payload = app.domain("payload", Pg.Column.jsonb(Schema.Struct({ quantity: Schema.NumberFromString })))
  const nested = app.domain("nested", payload.column())
  const events = app.table("events", { payload: payload.column() })
  const read = Query.select({
    direct: events.payload, cast: Cast.to(events.payload, nested.type())
  }).pipe(Query.from(events))
  const projection = Projection.compile(read)
  const stored = { quantity: "0042" }
  const row = projection.decode(render(read), { direct: stored, cast: stored })
  expect(row).toEqual({ direct: { quantity: 42 }, cast: { quantity: 42 } })
  expect(Schema.is(projection.schema)(row)).toBe(true)
})

test("a statement parameter cannot become a literal DDL default", () => {
  const value = Column.text()
  expect(() => Statement.make({ input: value }, ({ input }) => {
    model([app.domain("tag", value.pipe(Column.default(input)))])
    return Query.select({ input })
  })).toThrow(/unbound statement parameters/)
})

test("domain and constraint identifiers cannot silently truncate in PostgreSQL", () => {
  const long = "é".repeat(32)
  expect(() => app.domain(long, Column.int())).toThrow(/1–63 bytes/)
  expect(() => app.domain("positive", Column.int(), value => Query.gt(value, 0), { name: long })).toThrow(/1–63 bytes/)
  expect(() => Pg.Schema.make(long).domain("tag", Column.text())).toThrow(/1–63 bytes/)
  const json = Column.json(Schema.String)
  expect(() => Pg.Json.matchesSchema(json, true, { extensionSchema: long })).toThrow(/1–63 bytes/)
  expect(() => Pg.Column.checkJsonSchema({ name: long })).toThrow(/1–63 bytes/)
  expect(app.domain("a".repeat(63), Column.int()).name).toHaveLength(63)
})

test("constraints, table references, subqueries and nullability conflicts are rejected at runtime too", () => {
  const table = app.table("items", { count: Column.int() })
  expect(() => Pg.domain("bad", Column.int().pipe(Column.primaryKey) as never)).toThrow(/unbound/)
  expect(() => Pg.domain("bad", table.count as never)).toThrow(/unbound/)
  expect(() => Pg.domain("bad", Column.int(), value => value as never)).toThrow(/Boolean/)
  expect(() => Pg.domain("bad", Column.int(), value => Query.gt(value, table.count) as never)).toThrow(/tables/)
  expect(() => Pg.domain("bad", Column.int(), () => Query.exists(Query.select({ n: Query.literal(1) })) as never))
    .toThrow(/subqueries/)
  const required = Pg.domain("required", Column.int(), undefined, { notNull: true })
  expect(() => Column.nullable(required.column() as never)).toThrow(/NOT NULL/)
  expect(() => model([required, Pg.domain("required", Column.text())])).toThrow(/Conflicting domain/)
})

test("domains retain qualified enum and parent domain bases through transitive discovery", () => {
  const status = Pg.enum("status", ["active", "inactive"])
  const parent = Pg.domain("user_status", status.column())
  const child = app.domain("active_status", parent.column())
  const observed = model([child])
  expect(observed.domains?.map(item => item.baseType)).toEqual(['"public"."user_status"', '"public"."status"'])
  expect(observed.enums).toHaveLength(1)
  const live = { ...observed, domains: observed.domains!.map(domain => ({ ...domain, baseType: domain.baseType.replaceAll('"', "") })) }
  expect(diffDomains(observed, live)).toEqual([])
})

test("compare deparsed predicates without rewriting literal contents, and reverse domain alterations", () => {
  const source = model([app.domain("positive", Column.int().pipe(Column.default(Query.literal(1))), v => Query.gt(v, 0))])
  const live = { ...source, domains: [{
    ...source.domains![0]!, managed: false, baseType: "integer", defaultSql: "(1)::integer",
    checks: [{ name: "positive_check", sql: "VALUE > 0" }]
  }] }
  expect(diffDomains(source, live)).toEqual([])
  expect(diffDomains(empty, live)).toEqual([])
  expect(diffDomains(empty, source)[0]).toMatchObject({ kind: "dropDomain", safe: false, destructive: true })
  const external = model([app.domain("positive", Column.int(), undefined, { managed: false })])
  expect(diffDomains(external, empty)).toEqual([])
  expect(diffDomains(external, source)).toEqual([])
  const desired = model([app.domain("positive", Column.int(), v => Query.gt(v, 3), { notNull: true })])
  const [alter] = planPostgresSchemaDiff(desired, live).changes
  expect(alter).toMatchObject({ kind: "alterDomain", safe: false, destructive: false })
  expect(alter?.sql).toContain('drop constraint "positive_check"')
  expect(alter?.sql).toContain("drop default")
  expect(alter?.sql).toContain("set not null")
  expect(alter?.sql).toContain("check ((VALUE > 3))")
  expect(alter?.rollbackSql).toContain("set default (1)::integer")
  expect(alter?.rollbackSql).toContain("drop not null")
  const [manual] = planPostgresSchemaDiff(model([app.domain("positive", Column.text())]), source).changes
  expect(manual?.kind).toBe("manual")
  expect(manual?.sql).toBeUndefined()
  const text = (value: string) => model([app.domain("tag", Column.text(), v => Query.eq(v, value))])
  expect(diffDomains(text("a b"), text("a  b"))[0]?.kind).toBe("alterDomain")
})

test("pull and source discovery preserve inline schema builders, checks, defaults and table dependencies", async () => {
  const type = app.domain("positive", Column.int().pipe(Column.default(Query.literal(1))), v => Query.gt(v, 0),
    { notNull: true })
  const domain = Pg.Metadata.toDomainModel(type)
  const declaration = renderDomain(domain, undefined, column =>
    `Column.int().pipe(Column.default(Query.literal(${column.defaultSql})))`)
  const file = `test/.tmp-domains-${crypto.randomUUID()}.ts`
  try {
    await Bun.write(file, `
      import * as Pg from "effect-qb/postgres"
      import { Column, Query } from "effect-qb"
      export const positive = ${declaration}
      export const items = Pg.Schema.make("app").table("items", { amount: positive.column() })
      const app = Pg.Schema.make("app")
      export const description = app.domain("description", Column.text())
    `)
    const result = await discoverSourceSchema(process.cwd(), { include: [file] })
    expect(result.declarations.map(entry => entry.kind)).toEqual(["domainFactory", "tableFactory", "domainSchema"])
    expect(result.model.domains?.[0]).toEqual(domain)
    expect(result.model.tables[0]?.columns[0]?.ddlType).toBe('"app"."positive"')
  } finally {
    await Bun.file(file).delete()
  }
})

test("executable defaults preserve qualified identifiers and expression comparisons preserve operator casts", () => {
  const defaultSql = `"Mixed"."Func"('X  Y')`
  const generatedSql = `'A'::"Mixed"."State"`
  const table = app.table("example", {
    name: Column.text().pipe(Column.default(Pg.SchemaExpression.fromSql(defaultSql))),
    state: Column.text().pipe(Column.generated(Pg.SchemaExpression.fromSql(generatedSql)))
  })
  const ddl = planPostgresSchemaDiff(model([table]), empty).changes.find(item => item.kind === "createTable")?.sql
  expect(ddl).toContain(defaultSql)
  expect(ddl).toContain(generatedSql)
  const amount = (sql: string) => model([
    app.domain("amount", Column.number().pipe(Column.default(Pg.SchemaExpression.fromSql(sql))))
  ])
  expect(diffDomains(amount("1/2"), amount("1::numeric/2::numeric"))[0]?.kind).toBe("alterDomain")
  expect(diffDomains(amount("9007199254740992"), amount("9007199254740993"))[0]?.kind).toBe("alterDomain")
  const tag = (sql: string) => model([
    app.domain("tag", Column.text().pipe(Column.default(Pg.SchemaExpression.fromSql(sql))))
  ])
  expect(diffDomains(tag("'1234567890123456'"), tag("('1234567890123456')::text"))).toEqual([])
})

test("transitive domain discovery distinguishes arrays of domains from domains over arrays", () => {
  const amounts = app.domain("amount", Column.int().pipe(Column.default(Query.literal(4))))
  const tags = app.enum("tag", ["a", "b"])
  const list = app.domain("tag_list", tags.column().pipe(Pg.Column.array()))
  const table = app.table("lists", {
    units: amounts.column().pipe(Pg.Column.array()),
    tags: list.column()
  })
  expect(table.units.metadata.hasDefault).toBe(false)
  const source = model([table])
  expect(source.domains?.map(item => [item.name, item.baseType])).toEqual([
    ["amount", "int"], ["tag_list", '"app"."tag"[]']
  ])
  expect(source.enums.map(item => item.name)).toEqual(["tag"])
  expect(source.tables[0]?.columns.map(item => item.ddlType)).toEqual(['"app"."amount"[]', '"app"."tag_list"'])
})

test("portable arrays have the same PostgreSQL type in domains, metadata and rendered DDL", () => {
  const files = Column.blob().pipe(Pg.Column.array())
  const dates = Column.datetime().pipe(Pg.Column.array())
  const sized = Column.varchar(20).pipe(Pg.Column.array())
  const table = app.table("portable", { files, dates, sized })
  const source = model([table, app.domain("files", files), app.domain("dates", dates), app.domain("sized", sized)])
  const types = ["bytea[]", "timestamp[]", "varchar(20)[]"]
  expect(source.tables[0]?.columns.map(column => column.ddlType)).toEqual(types)
  expect(source.domains?.map(domain => domain.baseType)).toEqual(types)
  const sql = render(Query.createTable(table)).sql
  for (const type of types) expect(sql).toContain(type)
})

test("DDL comparisons preserve exact numbers, quoted function names and extension schemas", () => {
  const amount = app.domain("amount", Pg.Column.int8())
  const checks = (sql: string) => model([
    app.table("totals", { value: amount.column() }).pipe(Check.make("valid", Pg.SchemaExpression.fromSql(sql)))
  ])
  for (const [before, after] of [
    ["value > 9007199254740992", "value > 9007199254740993"],
    ['"X"."isGood"(value)', '"Y"."isGood"(value)'],
    ['"X"."is  good"(value)', '"X"."is good"(value)']
  ] as const) {
    expect(planPostgresSchemaDiff(checks(after), checks(before)).changes.map(change => change.kind))
      .toEqual(["dropConstraint", "addConstraint"])
  }
  const docs = (extensionSchema: string) => model([
    app.table("docs", { data: Pg.Column.jsonb(Schema.String).pipe(Pg.Column.checkJsonSchema({ extensionSchema })) })
  ])
  expect(planPostgresSchemaDiff(docs("extension2"), docs("extension1")).changes.map(change => change.kind))
    .toEqual(["dropConstraint", "addConstraint"])
})
