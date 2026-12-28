import { expect, test } from "bun:test"
import { SchemaExpression } from "effect-qb/postgres"
import type { ColumnModel, SchemaModel, TableModel, TableOptionSpec } from "effect-qb/postgres/metadata"

import { planPostgresSchemaDiff as diff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { selectedPostgresSchemaChanges, skippedPostgresSchemaChanges, withoutManagedMigrationTable } from "../../../packages/database/src/postgres/push.js"
import { renderMigrationFile } from "../../../packages/database/src/postgres/migrate.js"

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
