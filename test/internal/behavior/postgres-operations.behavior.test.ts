import { expect, test } from "bun:test"
import { Column, Table } from "effect-qb"
import { Column as PgColumn, enum as enumType, Metadata, SchemaExpression } from "effect-qb/postgres"
import type { ColumnModel, SchemaModel, TableModel, TableOptionSpec } from "effect-qb/postgres/metadata"

import { comparePostgresSchemas, planPostgresSchemaDiff as diff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { scheduleChanges } from "../../../packages/database/src/internal/postgres-dependencies.js"
import { renderPlan } from "../../../packages/database/src/internal/postgres-operation-sql.js"
import { selectedPostgresSchemaChanges, skippedPostgresSchemaChanges, withoutManagedMigrationTable } from "../../../packages/database/src/postgres/push.js"
import { renderMigrationFile } from "../../../packages/database/src/postgres/migrate.js"
import { decode, fromModel } from "../../../packages/database/src/postgres/catalog.js"

const col = (name: string, fields: Partial<ColumnModel> = {}): ColumnModel => ({
  name, ddlType: "integer", dbTypeKind: "int4", nullable: false, hasDefault: false, generated: false, ...fields
})

const table = (
  name: string,
  options: TableOptionSpec[] = [],
  columns: ColumnModel[] = [col("id"), col("ref")]
): TableModel => ({
  name, kind: "table", schemaName: "public", options, columns
})

const fk = (tableName: string, name?: string): TableOptionSpec => ({
  kind: "foreignKey", name, columns: ["ref"],
  references: () => ({ tableName, columns: ["id"] })
})
const primary = { kind: "primaryKey", columns: ["id"] } as const
const model = (...tables: TableModel[]): SchemaModel => ({ dialect: "postgres", enums: [], tables })

test("schedule detached operations before rendering any DDL, even when dependencies block rendering", () => {
  const schema = model(
    table("a_child", [fk("z_parent"), { kind: "index", columns: ["ref"] }]),
    table("z_parent", [primary])
  )
  const { changes, source, database } = comparePostgresSchemas(schema, model())
  const scheduled = scheduleChanges(changes, source, database)
  for (const change of [...changes, ...scheduled]) {
    expect("sql" in change || "rollbackSql" in change).toBe(false)
  }
  const tables = scheduled.filter(c => c.kind === "createTable")
  expect(tables.map(c => c.object.name)).toEqual(["z_parent", "a_child"])
  expect(tables[1]!.dependencies).toContain(tables[0]!.id)
  expect(renderPlan(JSON.parse(JSON.stringify(scheduled)))).toEqual(diff(schema, model()))

  // The invalid index method would throw during rendering. Missing extension
  // prerequisites instead withhold the blocked operations before rendering.
  const unsupported = { ...table("blocked", [{ kind: "index", columns: ["id"], method: "invalid method" }]),
    extensions: ["missing_extension"] }
  const blocked = diff(model(unsupported, table("available")), { ...model(), extensions: [] })
  expect(blocked.manualChanges.map(c => c.kind).sort()).toEqual(["createIndex", "createTable", "manual"])
  expect(blocked.safeChanges.map(c => c.key)).toContain("public.available")
  expect(() => diff(model(unsupported), model())).toThrow("Postgres index method")
})

test("create the parent first, then drop the child first, independent of name and source order", () => {
  const parent = table("z_parent", [primary])
  const child = table("a_child", [fk(parent.name)])
  for (const source of [model(child, parent), model(parent, child)]) {
    const plan = diff(source, model())
    const tables = plan.safeChanges.filter(c => c.kind === "createTable")
    expect(tables.map(c => c.key)).toEqual(["public.z_parent", "public.a_child"])
    expect(tables[1]!.dependencies).toContain(tables[0]!.id)
    expect(tables[1]!.sql).toContain('references "public"."z_parent" ("id")')
    const down = diff(model(), source)
    expect(down.changes.map(c => c.key)).toEqual(["public.a_child", "public.z_parent"])
    expect(down.changes.every(c => !c.reversible && c.risks.includes("dataLoss"))).toBe(true)
    expect(renderMigrationFile(down.executableChanges)).not.toContain("effect-db:down")
  }
})

test("cycles defer foreign keys while ordinary self-references stay inline", () => {
  const schema = model(
    table("a", [primary, fk("b")]),
    table("b", [primary, fk("a")]),
    table("self", [primary, fk("self")])
  )
  const up = diff(schema, model())
  const creates = up.safeChanges.filter(c => c.kind === "createTable")
  expect(creates.filter(c => c.sql?.includes("references")).map(c => c.key)).toEqual(["public.self"])
  const constraints = up.safeChanges.filter(c => c.kind === "addConstraint")
  expect(constraints).toHaveLength(2)
  for (const constraint of constraints) {
    for (const c of creates.filter(c => c.key !== "public.self")) expect(constraint.dependencies).toContain(c.id)
    expect(constraint.rollbackSql).toContain("drop constraint")
  }
  const down = diff(model(), schema)
  expect(down.changes.filter(c => c.kind === "dropConstraint")).toHaveLength(2)
  for (const dropped of down.changes.filter(c => c.kind === "dropTable" && c.key !== "public.self")) {
    for (const dependency of down.changes.filter(c => c.kind === "dropConstraint")) {
      expect(dropped.dependencies).toContain(dependency.id)
    }
  }
})

test("a referencing table waits for its target's standalone unique index", () => {
  const schema = model(
    table("a_child", [fk("z_parent")]),
    table("z_parent", [{ kind: "index", unique: true, columns: ["id"] }])
  )
  const up = diff(schema, model())
  const createIndex = up.changes.find(c => c.kind === "createIndex")!
  expect(up.changes.find(c => c.key === "public.a_child")!.dependencies).toContain(createIndex.id)
  const down = diff(model(), schema)
  expect(down.changes.find(c => c.kind === "dropIndex")!.dependencies)
    .toContain(down.changes.find(c => c.key === "public.a_child")!.id)
})

test("column changes carry exact before and after values, risk and inverse SQL", () => {
  const db = model(table('a."b', [], [col('c"d', { hasDefault: true, defaultSql: "7" })]))
  const source = model(table('a."b', [], [col('c"d', { nullable: true, hasDefault: true, defaultSql: "15" })]))
  const plan = diff(source, db)
  const alter = 'alter table "public"."a.""b" alter column "c""d"'
  expect(plan.safeChanges.map(c => c.sql).sort()).toEqual([alter + " drop not null", alter + " set default 15"])
  expect(plan.changes.map(c => c.rollbackSql).sort()).toEqual([alter + " set default 7", alter + " set not null"])
  expect(plan.changes.find(c => c.kind === "setDefault")).toMatchObject({
    before: { defaultSql: "7" }, after: { defaultSql: "15" },
    lock: "accessExclusive", transaction: "allowed", reversible: true
  })
  expect(diff(db, source).unsafeChanges[0]).toMatchObject({
    kind: "setNotNull", destructive: false, risks: expect.arrayContaining(["scan", "validation"])
  })
  const noDefault = model(table('a."b', [], [col('c"d')]))
  expect(diff(noDefault, db).safeChanges[0]!.sql).toBe(alter + " drop default")
  expect(diff(db, noDefault).safeChanges[0]!.rollbackSql).toBe(alter + " drop default")
})

test("a quoted enum is never mistaken for a varchar widening or a similarly named type", () => {
  const mixed = enumType("VaRcHaR", ["ok"])
  const source = Metadata.fromDiscoveredValues([mixed, Table.make("t", { id: mixed.column() })])
  const database = Metadata.fromDiscoveredValues([mixed, Table.make("t", { id: Column.varchar(10) })])
  const change = diff(source, database)
  expect(change.safeChanges).toEqual([])
  expect(change.manualChanges.map(c => c.kind)).toEqual(["manual"])
  const type = (ddlType: string) => model(table("t", [], [col("id", { ddlType, dbTypeKind: "state" })]))
  for (const [source, db] of [
    ['"State"', "state"], ['"State"[]', 'state[]'], ['"a  b"', '"a b"'],
    ['"status""A"', '"status""a"'], ['"integer"', "integer"], ['"Audit"."State"[]', 'audit.state[]'],
    ['_app."State"[]', '_app.state[]'], ['"VaRcHaR"(20)', 'varchar(10)']
  ] as const) expect(diff(type(source), type(db)).manualChanges).toHaveLength(1)
  for (const [source, db] of [
    ['"state"', "state"], ['"Audit"."State"[]', '"Audit"."State"[]'], ["int[]", "integer[]"]
  ] as const) expect(diff(type(source), type(db)).changes).toEqual([])
})

test("public enum arrays retain their identity through qualified catalog names", () => {
  const state = enumType("State", ["ok"])
  const source = Metadata.fromDiscoveredValues([Table.make("t", {
    values: state.column().pipe(PgColumn.array(), Column.nullable)
  })])
  const stored = (schema: string, nullable: boolean, name = "values") => ({
    ...model(table("t", [], [col(name, {
      ddlType: `${schema}."State"[]`, dbTypeKind: "State[]", typeKind: "b", typeSchema: schema, nullable
    })])),
    enums: source.enums
  })
  expect(diff(source, stored("public", true)).changes).toEqual([])
  expect(diff(source, stored("public", false)).safeChanges.map(c => c.kind)).toEqual(["dropNotNull"])
  expect(diff(source, stored("other", true)).manualChanges.map(c => c.kind)).toEqual(["manual"])
  expect(diff(source, stored("public", true, "old")).changes.map(c => c.kind)).toEqual(["renameColumn"])
  expect(diff(source, stored("other", true, "old")).changes.some(c => c.kind === "renameColumn")).toBe(false)
})

test("equivalent numeric modifiers permit ordinary in-place changes while different scales need review", () => {
  const fields = (ddlType: string, nullable = false) =>
    model(table("t", [], [col("amount", { ddlType, dbTypeKind: "numeric", nullable })]))
  for (const [source, db] of [
    ["numeric(10)", "numeric(10,0)"], ["decimal(12, 2)", "numeric(12,2)"], ["numeric(12, -2)[]", "numeric(12,-2)[]"]
  ] as const) {
    const plan = diff(fields(source, true), fields(db))
    expect(plan.safeChanges.map(c => c.kind)).toEqual(["dropNotNull"])
    expect(plan.safeChanges[0]?.rollbackSql).toContain("set not null")
  }
  expect(diff(fields("numeric(10,1)"), fields("numeric(10)")).manualChanges).toHaveLength(1)
})

test("nullable identity and primary key columns are rejected before planning or restoring an invalid snapshot", () => {
  const identity = col("id", { generated: true, identity: { generation: "always" } })
  const byDefault = col("id", { hasDefault: true, identity: { generation: "byDefault" } })
  for (const [id, options] of [
    [identity, []], [byDefault, []], [col("id"), [{ kind: "primaryKey", columns: ["ref", "id"] }]]
  ] as const) {
    const fields = (nullable: boolean) => model(table("t", [...options], [{ ...id, nullable }, col("ref")]))
    const before = fields(false)
    const invalid = fields(true)
    const snapshot = fromModel(before)
    const altered = { ...snapshot, tables: snapshot.tables.map(t => ({ ...t,
      columns: t.columns.map(c => c.name === "id" ? { ...c, nullable: true } : c)
    })) }
    expect(() => diff(invalid, before)).toThrow(/id.*nullable/)
    expect(() => diff(invalid, model())).toThrow(/id.*nullable/)
    expect(() => decode(JSON.stringify(altered))).toThrow(/id.*nullable/)
  }
})

test("a blocked prerequisite is never silently omitted even when selecting destructive changes", () => {
  const index: TableOptionSpec = { kind: "index", unique: true, columns: ["extra"] }
  const existing = model(table("t", [], [col("id")]))
  const required = model(table("t", [index], [col("id"), col("extra")]))
  const plan = diff(required, existing)
  expect(selectedPostgresSchemaChanges(plan, false)).toHaveLength(0)
  expect(skippedPostgresSchemaChanges(plan, false)).toHaveLength(2)
  expect(selectedPostgresSchemaChanges(plan, true).map(c => c.kind)).toEqual(["addColumn", "createIndex"])
  expect(plan.changes[1]!.blockedBy).toContain(plan.changes[0]!.id)

  const db = model(table("t", [], [col("id"), col("extra", { ddlType: "text", dbTypeKind: "text" })]))
  const risky = diff(required, db)
  expect(risky.changes.map(c => c.kind)).toEqual(["manual", "createIndex"])
  expect(selectedPostgresSchemaChanges(risky, true)).toHaveLength(0)
  expect(skippedPostgresSchemaChanges(risky, true)).toHaveLength(2)
  expect(risky.changes[1]!.blockedBy).toContain(risky.changes[0]!.id)
  expect(risky.changes[0]!.sql).toBeUndefined()
})

test("quoted names and live table definitions produce stable JSON-safe operations", () => {
  const first = { ...table("t", [primary]), schemaName: "a.b" }
  const second = { ...table("b.t", [primary]), schemaName: "a" }
  const create = diff(model(first, second), model())
  const again = diff(model(second, first), model())
  expect(new Set(create.changes.map(c => c.id)).size).toEqual(create.changes.length)
  expect(JSON.stringify(again.changes)).toBe(JSON.stringify(create.changes))
  expect(create.changes.every(c => !c.rollbackSql?.includes("cascade"))).toBe(true)
})

test("enum additions preserve order and defer dependent defaults until after commit", () => {
  const status = { kind: "enum", name: "status", values: ["draft"] } as const
  const ref = col("status", {
    typeKind: "e", typeSchema: "public", ddlType: "public.status", dbTypeKind: "status",
    hasDefault: true, defaultSql: "'approved'::public.status"
  })
  const database = { ...model(table("t")), enums: [status] }
  const source = {
    ...model(table("t", [], [...database.tables[0]!.columns, ref, col("optional", { nullable: true })])),
    enums: [{ ...status, values: ["draft", "rejected", "approved"] }]
  }
  const plan = diff(source, database)
  const additions = plan.safeChanges.filter(c => c.kind === "alterEnumAddValue")
  expect(additions.map(c => c.member)).toEqual(["rejected", "approved"])
  expect(additions.every(c => !c.reversible && c.transaction === "separate")).toBe(true)
  expect(plan.manualChanges.map(c => c.member)).toEqual(["status"])
  expect(plan.safeChanges.some(c => c.member === "optional")).toBe(true)
  expect(diff(source, { ...database, enums: source.enums }).safeChanges.some(c => c.member === "status")).toBe(true)
})

test("existing and new tables wait for unique constraints on existing parents", () => {
  const parent = table("parent", [{ kind: "unique", columns: ["id"] }])
  const child = table("child", [fk(parent.name)])
  for (const database of [model(table(parent.name)), model(table(parent.name), table(child.name))]) {
    const plan = diff(model(parent, child), database)
    expect(plan.safeChanges.map(c => c.object.name)).toEqual(["parent", "child"])
    expect(plan.safeChanges[1]!.dependencies).toContain(plan.safeChanges[0]!.id)
  }
})

test("a referenced key is preserved when an unchanged foreign key still depends on it", () => {
  const child = table("child", [fk("parent")])
  const parent = table("parent", [{ kind: "index", unique: true, columns: ["id"] }])
  const changedKey = table("parent", [{ kind: "index", unique: true, columns: ["id"], include: ["ref"] }])
  const plan = diff(model(child, changedKey), model(child, parent))
  expect(plan.executableChanges).toHaveLength(0)
  expect(plan.manualChanges.map(c => c.kind)).toEqual(["dropIndex", "createIndex"])
})

test("a blocked replacement leaves the existing index intact", () => {
  const old = model(table("t", [{ kind: "index", name: "i", columns: ["id"] }]))
  const desired = model(table("t", [{ kind: "index", name: "i", columns: ["ref"] }],
    [col("id"), col("ref", { ddlType: "text", dbTypeKind: "text" })]))
  const plan = diff(desired, old)
  expect(plan.executableChanges).toHaveLength(0)
  expect(plan.manualChanges.map(c => c.kind).sort()).toEqual(["createIndex", "dropIndex", "manual"])
})

test("an unmanaged dependent view preserves its table and associated indexes", () => {
  const database = {
    ...model(table("t", [{ kind: "index", columns: ["id"] }])),
    views: [{ kind: "view", name: "v", materialized: false, sql: "select * from t", dependencies: [{ name: "t" }] }] as const
  }
  const plan = diff(model(), database)
  expect(plan.executableChanges).toHaveLength(0)
  expect(plan.manualChanges.find(c => c.kind === "dropTable")?.summary).toContain("public.v")
})

test("unschedulable view cycles still allow unrelated work", () => {
  const view = (name: string, dep: string) => ({
    kind: "view" as const, name, materialized: false, sql: "select * from " + dep, dependencies: [{ name: dep }]
  })
  const plan = diff({ ...model(table("unrelated")), views: [view("a", "b"), view("b", "a"), view("c", "a")] }, model())
  expect(plan.manualChanges.map(c => c.object.name).sort()).toEqual(["a", "b", "c"])
  expect(plan.executableChanges.map(c => c.kind)).toEqual(["createSchema", "createTable"])
})

test("only a foreign key can depend on its own object", () => {
  const plan = diff({
    ...model(),
    domains: [{ kind: "domain", managed: true, name: "recursive", baseType: "recursive", nullable: true, checks: [] }],
    views: [{ kind: "view", name: "v", materialized: false, sql: "select * from v", dependencies: [{ name: "v" }] }]
  }, model())
  expect(plan.manualChanges.map(c => c.object.name).sort()).toEqual(["recursive", "v"])
})

test("removing a primary key must precede relaxing nullability of the key", () => {
  const initial = model(table("t", [primary]))
  const desired = model(table("t", [], [col("id", { nullable: true }), col("ref")]))
  const change = diff(desired, initial)
  expect(change.safeChanges).toEqual([])
  expect(change.executableChanges.map(c => c.kind)).toEqual(["dropConstraint", "dropNotNull"])
  expect(change.executableChanges[1]!.blockedBy).toEqual([change.executableChanges[0]!.id])
  expect(diff(initial, desired).safeChanges).toEqual([])
})

test("changing object kinds waits for the old name to be released", () => {
  const view = { kind: "view", name: "v", materialized: false, sql: "select 1", dependencies: [] } as const
  const from = model(table("v"))
  const to = { ...model(), views: [view] }
  const plan = diff(to, from)
  expect(plan.safeChanges).toEqual([])
  expect(plan.executableChanges.map(c => c.kind)).toEqual(["dropTable", "createView"])
  expect(diff(from, to).manualChanges.map(c => c.kind)).toEqual(["createTable"])
})

test("removing an enum from declarations cannot drop a type still used by a default", () => {
  const status = { kind: "enum", name: "status", values: ["draft"] } as const
  const app = model(table("t", [], [col("id", { hasDefault: true, defaultSql: "length('draft'::public.status::text)" })]))
  const database = { ...app, enums: [status] }
  expect(diff(app, database).manualChanges.map(c => c.kind)).toEqual(["dropEnum"])
  const released = model(table("t", [], [col("id")]))
  expect(diff(released, database).executableChanges.map(c => c.kind)).toEqual(["dropDefault", "dropEnum"])
})

test("collated casts retain dependencies when changing a default or dropping its type", () => {
  const state = { kind: "enum", name: "state", values: ["draft"] } as const
  const withDefault = (sql?: string) => model(table("t", [], [
    col("s", { dbTypeKind: "text", ddlType: "text", hasDefault: sql !== undefined, defaultSql: sql })
  ]))
  for (const sql of [
    `'sent'::public.state::text COLLATE "C"`,
    `cast /* cast */ ('sent' as public.state)::text COLLATE"C"`,
    `'sent'::public.state::text COLLATE /* outer /* inner */ comment */ pg_catalog /*schema*/ . "C"`,
    `'sent'::public.state::text COLLATE -- comment\n"C"`,
    `'sent'::public.state::text COLLATE"C" || 'it''s COLLATE "C"' COLLATE"C"`,
    `$tag$sent$tag$::public.state::text COLLATE"C"`,
    `cast(($$sent$$) as "public"."state")::text COLLATE "C"`,
    `length('sent'::public.state::text COLLATE "pg_catalog"."C")::text`
  ]) {
    const current = { ...withDefault(), enums: [state] }
    const final = { ...withDefault(sql), enums: [{ ...state, values: ["draft", "sent"] }] }
    const adding = diff(final, current)
    expect(adding.safeChanges.map(c => c.kind)).toEqual(["alterEnumAddValue"])
    expect(adding.manualChanges.map(c => c.kind)).toEqual(["setDefault"])
    expect(diff(withDefault(sql), final).manualChanges.map(c => c.kind)).toEqual(["dropEnum"])
    expect(diff(withDefault(), final).executableChanges.map(c => c.kind)).toEqual(["dropDefault", "dropEnum"])
  }
  for (const sql of [
    `'public.state COLLATE "C"'::text COLLATE "C"`,
    `'it''s ::public.state COLLATE"C"'::text COLLATE/* ::public.state */"C"`,
    `$tag$::public.state COLLATE"C"$tag$::text COLLATE "C"`,
    `E'it\\'s ::public.state'::text COLLATE "C"`
  ]) {
    const text = withDefault(sql)
    expect(diff(text, { ...text, enums: [state] }).executableChanges.map(c => c.kind)).toEqual(["dropEnum"])
  }
})

test("decimal scale inside an expression can change a default or a generated value", () => {
  const fields = (literal: string) => model(table("t", [], [
    col("amount", { hasDefault: true, defaultSql: `scale(${literal})` }),
    col("size", { generated: true, generatedSql: `length((${literal})::text)` })
  ]))
  const changes = diff(fields("1.00"), fields("1.0"))
  expect(changes.safeChanges.map(c => c.kind)).toEqual(["setDefault"])
  expect(changes.manualChanges.map(c => c.member)).toEqual(["size"])
  expect(diff(fields("1.00"), fields("(1.00)")).changes).toEqual([])
})

test("migration table filtering distinguishes periods inside quoted identifiers", () => {
  const other = { ...table("c"), schemaName: "a.b" }
  const own = { ...table("b.c"), schemaName: "a" }
  expect(withoutManagedMigrationTable(model(own, other), '"a"."b.c"').tables).toEqual([other])
})

test("default comparisons allow equivalent literal casts without normalizing inside string values", () => {
  const text = (ddlType: string, defaultSql: string) => model(table("t", [], [
    col("label", { ddlType, dbTypeKind: ddlType.split("(")[0]!, defaultSql, hasDefault: true })
  ]))
  for (const ddlType of ["text", "varchar(10)"]) {
    const source = text(ddlType, "'a  b'")
    const database = text(ddlType, ddlType === "text" ? "('a  b')::text" : "('a  b')::varchar")
    expect(diff(source, database).changes).toEqual([])
    expect(diff(text(ddlType, "'a b'"), database).safeChanges.map(c => c.kind)).toEqual(["setDefault"])
  }
})

test("default casts match the column's exact quoted and qualified type", () => {
  const fields = (ddlType: string, defaultSql: string) => model(table("t", [], [
    col("label", { ddlType, dbTypeKind: ddlType, defaultSql, hasDefault: true })
  ]))
  for (const type of ['"State"', '"Biz"."State"', 'biz."Custom""State"', 'biz.state', '"integer"']) {
    expect(diff(fields(type, "'draft'"), fields(type, "'draft'::" + type)).changes).toEqual([])
  }
  for (const [type, cast] of [
    ["text", '"Text"'], ["integer", '"integer"'], ['biz."State"', 'other."State"'],
    ['"Biz"."State"', 'biz."State"'], ['"State"', 'state']
  ] as const) {
    const plan = diff(fields(type, "'1'"), fields(type, "'1'::" + cast))
    expect(plan.safeChanges.map(c => c.kind)).toEqual(["setDefault"])
  }
})

test("moving an index across tables must release its relation name first", () => {
  const index: TableOptionSpec = { kind: "index", name: "shared", columns: ["id"] }
  const database = model(table("a"), table("z", [index]))
  const plan = diff(model(table("a", [index]), table("z")), database)
  expect(plan.safeChanges).toEqual([])
  expect(plan.executableChanges.map(c => c.kind)).toEqual(["dropIndex", "createIndex"])
  const move = diff(model(table("a"), table("z"), table("shared")), database)
  expect(move.safeChanges).toEqual([])
  expect(move.executableChanges.map(c => c.kind)).toEqual(["dropIndex", "createTable"])
  const unique = diff(model(table("a", [{ kind: "unique", columns: ["id"], name: "shared" }]), table("z")), database)
  expect(unique.safeChanges).toEqual([])
  expect(unique.executableChanges.map(c => c.kind)).toEqual(["dropIndex", "addConstraint"])
})

test("deleting generated columns precedes deleting columns they may read", () => {
  const db = model(table("t", [], [col("id"), col("a"), col("z", { generated: true, generatedSql: "a * 2" })]))
  const desired = model(table("t", [], [col("id")]))
  expect(diff(desired, db).changes.map(c => c.member)).toEqual(["z", "a"])
})

test("generated text functions compare varchar references without PostgreSQL's implicit casts", () => {
  const input = col('a"b', { ddlType: "character varying(40)", dbTypeKind: "varchar" })
  const schema = (generatedSql: string, name = "folded", owner = "items") => model(table(owner, [], [
    input, col(name, { ddlType: "text", dbTypeKind: "text", generated: true, generatedSql })
  ]))
  const stored = schema('upper(lower(("a""b")::text))')
  const source = 'upper(lower("a""b"))'
  expect(diff(schema(source), stored).changes).toEqual([])
  expect(diff(schema(source + ' COLLATE "C"'), schema('upper(lower("a""b"::text)) COLLATE "C"')).changes).toEqual([])
  expect(diff(schema(source, "new_name"), stored).changes.map(c => c.kind)).toEqual(["renameColumn"])
  expect(diff(schema(source, "folded", "renamed"), stored).changes.map(c => c.kind)).toEqual(["renameTable"])
  const changed = diff(schema('upper("a""b")'), stored).manualChanges
  expect(changed).toMatchObject([{ kind: "manual", before: { generatedSql: 'upper(lower(("a""b")::text))' } }])
})

test("generated casts that can change resolution, values or precision still require review", () => {
  const label = col("label", { ddlType: "varchar(40)", dbTypeKind: "varchar" })
  const schema = (generatedSql: string, input = label) => model(table("items", [], [
    input, col("folded", { ddlType: "text", dbTypeKind: "text", generated: true, generatedSql })
  ]))
  for (const expression of [
    "lower(label::varchar(3)::text)", "lower(label::custom.text)", "lower(other::text)",
    "lower(label::text) COLLATE \"C\"", "upper(label::text)"
  ]) {
    expect(diff(schema(expression), schema("lower(label)")).manualChanges).toHaveLength(1)
  }
  for (const fn of ["app.lower", "pg_typeof", "custom_fn", '"Lower"']) {
    expect(diff(schema(`${fn}(label::text)`), schema(`${fn}(label)`)).manualChanges).toHaveLength(1)
  }
  for (const input of [
    col("label"), { ...label, typeKind: "d" }, { ...label, typeSchema: "custom" },
    { ...label, ddlType: "varchar[]", dbTypeKind: "varchar[]" }
  ]) {
    expect(diff(schema("lower(label::text)", input), schema("lower(label)", input)).manualChanges).toHaveLength(1)
  }
  expect(diff(schema("lower(label) || scale(1.0)"), schema("lower(label::text) || scale(1.00)")).manualChanges).toHaveLength(1)
})

test("numeric comparisons keep quoted column names distinct from SQL keywords", () => {
  const schema = (sql: string) => {
    const predicate = SchemaExpression.fromSql(sql)
    return model(table("items", [
      { kind: "check", name: "amount_check", predicate },
      { kind: "index", name: "amount_idx", columns: ["amount"], predicate }
    ], [col("amount"), col("true", { ddlType: "boolean", dbTypeKind: "bool" })]))
  }
  for (const value of ["1.0", "9007199254740993", "1e-300"]) {
    const observed = schema(`"true" AND amount > ${value}`)
    expect(diff(schema(`true AND amount > ${value}`), observed).changes.map(c => c.kind).sort())
      .toEqual(["addConstraint", "createIndex", "dropConstraint", "dropIndex"])
    expect(diff(schema(`"true" AND "amount" > ${value}`), observed).changes).toEqual([])
  }
})

test("checks and partial indexes preserve numeric literals while matching text comparisons", () => {
  const schema = (sql: string) => {
    const predicate = SchemaExpression.fromSql(sql)
    return model(table("items", [
      { kind: "check", name: "label_check", predicate },
      { kind: "index", name: "label_idx", columns: ["label"], predicate }
    ], [col("label", { ddlType: "varchar(40)", dbTypeKind: "varchar" })]))
  }
  for (const [before, after] of [
    ["scale(1.0)", "scale(1.00)"], ["9007199254740992", "9007199254740993"],
    ["1e-300", "1e-301"]
  ]) {
    const plan = diff(schema(`lower(label) = ${after}::text`), schema(`lower(label::text) = ${before}::text`))
    expect(plan.changes.map(c => c.kind).sort()).toEqual(["addConstraint", "createIndex", "dropConstraint", "dropIndex"])
    expect(plan.changes.find(c => c.kind === "createIndex")?.sql).toContain(after)
  }
  expect(diff(schema("lower(label) = 'x'"), schema("lower(label::text) = 'x'::text")).changes).toEqual([])
  expect(diff(schema("'x' <> upper(label)"), schema("'x'::text <> upper(label::text)")).changes).toEqual([])
  for (const fn of ["app.lower", "length", "custom_fn", '"Lower"']) {
    expect(diff(schema(`${fn}(label) = '1'`), schema(`${fn}(label) = '1'::text`)).changes).toHaveLength(4)
  }
})

test("generated columns block changes to their inputs until explicitly dropped", () => {
  const label = col("Label", { ddlType: "varchar(10)", dbTypeKind: "varchar" })
  const extra = { ...label, name: "extra" }
  const derived = col("derived", {
    ddlType: "text", dbTypeKind: "text", generated: true, generatedSql: `lower("Label"::text) || 'extra'`
  })
  const wider = { ...label, ddlType: "varchar(20)", nullable: true }
  const database = model(table("items", [], [label, extra, derived]))
  const plan = diff(model(table("items", [], [wider, { ...extra, ddlType: "varchar(40)" }, derived])), database)
  expect(plan.safeChanges.map(c => c.member)).toEqual(["extra"])
  expect(plan.manualChanges.map(c => c.kind)).toEqual(["alterColumnType", "dropNotNull"])
  expect(plan.manualChanges[0]?.summary).toContain("derived")
  expect(selectedPostgresSchemaChanges(plan, true)).toEqual(plan.safeChanges)

  const removing = diff(model(table("items", [], [wider, extra])), database)
  expect(removing.safeChanges).toEqual([])
  expect(removing.executableChanges.map(c => c.kind)).toEqual(["dropColumn", "alterColumnType", "dropNotNull"])
  expect(removing.changes[1]?.blockedBy).toEqual([removing.changes[0]!.id])
  const changed = { ...derived, generatedSql: "lower(extra::text)" }
  const blocked = diff(model(table("items", [], [extra, changed])), database)
  expect(blocked.executableChanges).toEqual([])
  expect(blocked.manualChanges.map(c => c.kind).sort()).toEqual(["dropColumn", "manual"])
})

test("quoted identifiers in generation expressions and type casts match catalog names", () => {
  const label = col('a"b', { ddlType: "varchar(10)", dbTypeKind: "varchar" })
  const other = { ...label, name: 'a""b' }
  const derived = col("derived", {
    ddlType: "text", dbTypeKind: "text", generated: true, generatedSql: 'lower("a""b")'
  })
  const before = model(table("t", [], [label, other, derived]))
  const after = model(table("t", [], [{ ...label, ddlType: "varchar(20)" }, { ...other, ddlType: "varchar(20)" }, derived]))
  const plan = diff(after, before)
  expect(plan.manualChanges.map(c => c.member)).toEqual([label.name])
  expect(plan.safeChanges.map(c => c.member)).toEqual([other.name])

  const state = { kind: "enum", name: 's"t', schemaName: 'a"b', values: ["draft"] } as const
  const status = col("status", {
    ddlType: "text", dbTypeKind: "text", hasDefault: true, defaultSql: `'draft'::"a""b"."s""t"::text`
  })
  const target = model(table("t", [], [status]))
  const removal = diff(target, { ...target, enums: [state] })
  expect(removal.manualChanges.map(c => c.kind)).toEqual(["dropEnum"])
})

test("a new generation expression depends on actual inputs and falls back conservatively on unknown SQL", () => {
  const label = col("label", { ddlType: "text", dbTypeKind: "text" })
  const database = model(table("t", [], [label, col("extra")]))
  const desired = (generatedSql: string) => model(table("t", [], [
    label,
    { ...label, name: "extra" }, // changing integer to text is manual
    { ...label, name: "derived", generated: true, generatedSql }
  ]))
  const independent = diff(desired("lower(label)"), database)
  expect(independent.safeChanges.map(c => c.member)).toEqual(["derived"])
  for (const expression of ["lower(extra)", 'extra COLLATE "C"']) {
    const dependent = diff(desired(expression), database)
    expect(dependent.executableChanges).toEqual([])
    expect(dependent.manualChanges.map(c => c.member)).toEqual(["extra", "derived"])
  }
})

test("a cyclic table being replaced by a view must be dropped after its constraints and before that view", () => {
  const database = model(table("x", [primary, fk("y")]), table("y", [primary, fk("x")]))
  const source = { ...model(), views: [{ kind: "view", name: "x", materialized: false, sql: "select 1", dependencies: [] }] } as const
  const plan = diff(source, database)
  const drop = plan.changes.find(c => c.kind === "dropTable" && c.object.name === "x")!
  expect(plan.changes.find(c => c.kind === "createView")!.dependencies).toContain(drop.id)
})

test("a newly introduced external reference protects its target from simultaneous removal", () => {
  const status = { kind: "enum", name: "status", values: ["draft"] } as const
  const database = { ...model(table("parent", [primary])), enums: [status] }
  const desired = model(table("child", [fk("parent")], [
    col("id"), col("ref"), col("status", { ddlType: "public.status", dbTypeKind: "status", typeKind: "e" })
  ]))
  const plan = diff(desired, database)
  expect(plan.executableChanges.map(c => c.kind)).toEqual(["createTable"])
  expect(plan.manualChanges.map(c => c.kind).sort()).toEqual(["dropEnum", "dropTable"])
})

test("self references with a redundant unique index avoid cycles in both directions", () => {
  const source = model(table("self", [primary, fk("self"), { kind: "index", columns: ["id"], unique: true }]))
  expect(diff(source, model()).safeChanges.map(c => c.kind)).toEqual(["createSchema", "createTable", "createIndex", "addConstraint"])
  expect(diff(model(), source).executableChanges.map(c => c.kind)).toEqual(["dropConstraint", "dropIndex", "dropTable"])
})

test("PostgreSQL deparsed collated defaults and generated values compare structurally", () => {
  const fields = (defaultSql: string, generatedSql: string) => model(table("users", [], [
    col("email", { ddlType: "text", dbTypeKind: "text" }),
    col("nickname", { ddlType: "text", dbTypeKind: "text", hasDefault: true, defaultSql }),
    col("email_c", { ddlType: "text", dbTypeKind: "text", generated: true, generatedSql })
  ]))
  const stored = fields(`('foo'::text COLLATE "C")`, `email COLLATE "C"`)
  const desired = fields(`(cast('foo' as text) collate "C")`, `("email" collate "C")`)
  expect(diff(desired, stored).changes).toEqual([])
  const commented = fields(`cast('foo' as text)COLLATE/* comment */"C"`, '"email"COLLATE"C"')
  expect(diff(commented, stored).changes).toEqual([])
  const changed = fields(`(cast('foo' as text) collate "c")`, `("email" collate "custom"."C")`)
  expect(diff(changed, stored).changes.map(c => c.kind).sort()).toEqual(["manual", "setDefault"])
  const literal = fields(`(cast('foo collate "C"' as text) collate "C")`, `("email" collate "C")`)
  expect(diff(literal, stored).safeChanges[0]?.sql).toContain(`'foo collate "C"'`)
})

test("a differently named primary key waits for the old key and cannot leave the table unprotected", () => {
  const observed = model(table("t", [{ ...primary, name: "old" }]))
  const replace = { kind: "primaryKey", name: "new", columns: ["ref"] } as const
  const plan = diff(model(table("t", [replace])), observed)
  expect(plan.safeChanges).toEqual([])
  expect(plan.executableChanges.map(c => c.kind)).toEqual(["dropConstraint", "addConstraint"])
  expect(plan.executableChanges[1]!.blockedBy).toEqual([plan.executableChanges[0]!.id])

  const needsManualTypeChange = model(table("t", [replace], [
    col("id"), col("ref", { ddlType: "text", dbTypeKind: "text" })
  ]))
  const blocked = diff(needsManualTypeChange, observed)
  expect(selectedPostgresSchemaChanges(blocked, true)).toEqual([])
  expect(blocked.manualChanges.map(c => c.kind).sort()).toEqual(["addConstraint", "dropConstraint", "manual"])
})

test("conflicting new relation claims are both withheld, including implicit backing indexes", () => {
  const index: TableOptionSpec = { kind: "index", name: "shared", columns: ["id"] }
  const plan = diff(model(table("a", [index]), table("b", [index])), model())
  expect(plan.manualChanges.map(c => c.kind)).toEqual(["createIndex", "createIndex"])
  const names = diff(model(table("users", [primary]), table("users_pkey")), model())
  expect(names.manualChanges.map(c => c.kind)).toEqual(["createTable", "createTable"])
  const isolated = diff(model(table("a", [index]), { ...table("b", [index]), schemaName: "other" }), model())
  expect(isolated.manualChanges).toEqual([])
})

test("renaming a table requires matching columns, not just the same series of SQL types", () => {
  const plan = diff(model(table("prices", [], [col("cents"), col("tax")])), model(table("users")))
  expect(plan.safeChanges.map(c => c.kind)).toEqual(["createTable"])
  expect(plan.unsafeChanges.map(c => c.kind)).toEqual(["dropTable"])
})

test("generated expressions depend on identity columns regardless of alphabetical order", () => {
  const db = model(table("t", [], [col("id")]))
  for (const [id, derived] of [["a", "z"], ["z", "a"]] as const) {
    const desired = model(table("t", [], [
      col("id"),
      col(id, { generated: true, identity: { generation: "always" } }),
      col(derived, { generated: true, generatedSql: `${id} * 2` })
    ]))
    expect(diff(desired, db).safeChanges.map(c => c.member)).toEqual([id, derived])
    expect(diff(db, desired).executableChanges.map(c => c.member)).toEqual([derived, id])
  }
})

test("a new foreign key cannot be installed against a retiring or deferred unique key", () => {
  const old = { kind: "index", columns: ["id"], unique: true } as const
  const db = model(table("parent", [old]), table("child"))
  const child = table("child", [fk("parent")])
  const usable = diff(model(table("parent", [primary]), child), db)
  const add = usable.changes.find(c => c.kind === "addConstraint" && c.after.kind === "foreignKey")!
  const drop = usable.changes.find(c => c.kind === "dropIndex")!
  expect(add.dependencies).toContain(drop.id)
  expect(add.safe).toBe(false)

  for (const replacement of [
    [], [{ ...primary, deferrable: true }], [{ ...old, unique: false }],
    [{ ...old, predicate: SchemaExpression.fromSql("id > 0") }]
  ]) {
    const blocked = diff(model(table("parent", replacement), child), db)
    expect(blocked.manualChanges.some(c => c.kind === "dropIndex")).toBe(true)
    expect(blocked.manualChanges.some(c => c.kind === "addConstraint" && c.after.kind === "foreignKey")).toBe(true)
  }
})

test("same-named indexes and check constraints match and roll back independently", () => {
  const check = { kind: "check", name: "shared", predicate: SchemaExpression.fromSql("id > 0") } as const
  const index = { kind: "index", name: "shared", columns: ["id"] } as const
  const initial = model(table("users", [check, index]))
  const next = model(table("users", [{ ...check, name: "checked" }, { ...index, name: "indexed" }]))
  const changes = diff(next, initial).safeChanges
  expect(changes.map(c => c.kind).sort()).toEqual(["renameConstraint", "renameIndex"])
  expect(changes.find(c => c.kind === "renameConstraint")?.rollbackSql).toContain('rename constraint "checked" to "shared"')
  expect(changes.find(c => c.kind === "renameIndex")?.rollbackSql).toContain('"indexed" rename to "shared"')
})

const staged = (validated: boolean, checkName = "amount.ok"): SchemaModel => ({
  ...model(
    table("parents", [primary]),
    table("orders", [
      { kind: "check", name: checkName, predicate: SchemaExpression.fromSql("id > 0"), validated },
      { kind: "foreignKey", name: "parent", columns: ["ref"], references: () => ({ tableName: "parents", columns: ["id"] }), validated }
    ])
  ),
  domains: [{
    kind: "domain", name: "amount", baseType: "integer", managed: true, nullable: true,
    checks: [{ name: "positive", sql: "value > 0", validated }]
  }]
})

test("validate existing NOT VALID foreign keys, checks and domain checks without replacing them", () => {
  const plan = diff(staged(true), staged(false))
  expect(plan.changes.map(c => c.sql).sort()).toEqual([
    'alter domain "public"."amount" validate constraint "positive"',
    'alter table "public"."orders" validate constraint "amount.ok"',
    'alter table "public"."orders" validate constraint "parent"'
  ])
  for (const change of plan.changes) {
    expect(change).toMatchObject({
      kind: "validateConstraint", before: { validated: false }, after: { validated: true },
      safe: false, destructive: false, transaction: "allowed", reversible: false,
      lock: change.object.kind === "table" ? "shareUpdateExclusive" : "unknown",
      risks: expect.arrayContaining(["scan", "validation", "irreversible"])
    })
  }
  const renamed = diff(staged(true, 'new"name'), staged(false))
  const rename = renamed.changes.find(c => c.kind === "renameConstraint")!
  const validate = renamed.changes.find(c => c.kind === "validateConstraint" && c.member === 'new"name')!
  expect(rename.after).toMatchObject({ validated: false })
  expect(validate.sql).toEndWith('validate constraint "new""name"')
  expect(validate.dependencies).toContain(rename.id)
  expect(diff(staged(false), staged(false)).changes).toHaveLength(0)
})

test("staged constraints are installed NOT VALID by ALTER and retain that status on rollback", () => {
  const plan = diff(staged(false), model())
  const deferred = plan.changes.filter(c => c.kind === "addConstraint")
  expect(deferred).toHaveLength(2)
  for (const change of deferred) {
    expect(change.sql).toEndWith(" not valid")
    expect(change.risks).not.toContain("scan")
    expect(change.dependencies).toContain(plan.changes.find(c => c.kind === "createTable" && c.object.name === "orders")!.id)
  }
  expect(plan.changes.find(c => c.kind === "createDomain")?.sql).toContain(
    'alter domain "public"."amount" add constraint "positive" check (value > 0) not valid')
  const rollback = renderMigrationFile(plan.executableChanges)
  expect(rollback).toContain("not valid")
  const remove = diff(model(table("parents", [primary]), table("orders")), staged(false))
  for (const change of remove.changes.filter(c => c.kind === "dropConstraint")) {
    expect(change.rollbackSql).toEndWith(" not valid")
  }
})

test("comparison owns its metadata even if both input catalogs change before or after scheduling", () => {
  const labels = ["open", "closed"]
  const previousLabels = ["draft"]
  const view = { kind: "view" as const, name: "report", sql: "select 1 as count", materialized: false, dependencies: [{ name: "rows" }] }
  const check = { name: "positive", sql: "value > 0" }
  const sequence = {
    kind: "sequence" as const, name: "ids", dataType: "bigint" as const, start: "1", min: "1",
    max: "9223372036854775807", cache: "1", cycle: false, increment: "1", managed: true
  }
  const extension = { kind: "extension" as const, name: "unknown", schemaName: "custom", version: "1" }
  const parent = { tableName: "rows", columns: ["id"] as const }
  const desired = {
    ...model(table("rows", [primary]), table("child", [{ kind: "foreignKey", columns: ["ref"], references: () => parent }])),
    enums: [{ kind: "enum" as const, name: "state", values: labels }], views: [view],
    domains: [{ kind: "domain" as const, name: "quantity", managed: true, nullable: true, baseType: "integer", checks: [check] }],
    sequences: [sequence], extensions: [extension]
  }
  const observed = { ...model(), enums: [{ kind: "enum" as const, name: "old_state", values: previousLabels }], extensions: [] }
  const comparison = comparePostgresSchemas(desired, observed)
  const expected = JSON.stringify(diff(desired, observed))
  parent.tableName = "renamed"
  view.dependencies[0]!.name = "other"
  const scheduled = scheduleChanges(comparison.changes, comparison.source, comparison.database)
  const plan = renderPlan(scheduled)
  labels.push("archived")
  previousLabels[0] = "deleted"
  view.sql = "select 2 as count"
  check.sql = "value > 100"
  sequence.increment = "10"
  extension.version = "2"
  expect(JSON.stringify(plan)).toBe(expected)
  expect(JSON.stringify(renderPlan(scheduled))).toBe(expected)
  expect(comparison.source.tables[1]?.options[0]).toMatchObject({ kind: "foreignKey" })
  const reference = comparison.source.tables[1]!.options[0]!
  if (reference.kind === "foreignKey") expect(reference.references().tableName).toBe("rows")
})

test("an intermediate domain alteration retains validation state until VALIDATE CONSTRAINT", () => {
  const domain = (defaultSql: string, validated: boolean): SchemaModel => ({
    ...model(), domains: [{
      kind: "domain", name: "amount", baseType: "integer", nullable: true, managed: true,
      defaultSql, checks: [{ name: "positive", sql: "value > 0", validated }]
    }]
  })
  const [alter, validate] = diff(domain("2", true), domain("1", false)).changes
  expect(alter).toMatchObject({
    kind: "alterDomain", sql: 'alter domain "public"."amount" set default 2',
    before: { defaultSql: "1", checks: [{ name: "positive", validated: false }] },
    after: { defaultSql: "2", checks: [{ name: "positive", validated: false }] }
  })
  expect(validate).toMatchObject({
    kind: "validateConstraint", sql: 'alter domain "public"."amount" validate constraint "positive"',
    before: { validated: false }, after: { validated: true }, dependencies: [alter!.id]
  })
  // A request for deferred validation must not unvalidate an already validated check.
  const downgrade = diff(domain("2", false), domain("1", true)).changes
  expect(downgrade).toMatchObject([{ kind: "alterDomain", after: { checks: [{ validated: true }] } }])
})
