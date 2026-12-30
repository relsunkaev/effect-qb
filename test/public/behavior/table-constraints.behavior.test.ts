import { expect, test } from "bun:test"
import { Column, ForeignKey, PrimaryKey, Query, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const fields = { id: Column.int(), team: Column.int(), name: Column.text() }
const child = Table.make("child", fields)
const parent = Table.make("parent", fields)
const alias = Table.alias(parent, "p")
const renderer = Pg.Renderer.make()
const dynamic = (name: string) => name

test("a name on an inline primary key produces exactly one key and one primary arbiter", () => {
  const base = Table.make("inline_pk", { id: Column.int().pipe(Column.primaryKey), role: Column.text() })
  const named = base.pipe(
    PrimaryKey.make(t => t.id, PrimaryKey.named("inline_pk_pkey")),
    Unique.make(t => t.role)
  )
  const ddl = renderer.render(Query.createTable(named)).sql
  expect(ddl).toContain('constraint "inline_pk_pkey" primary key ("id")')
  expect(ddl.match(/primary key/g)).toHaveLength(1)
  expect(named[Table.TypeId].primaryKey).toEqual(["id"])
  expect(named[Table.TypeId].conflictArbiters.filter(key => key.columns[0] === "id")).toEqual([
    { columns: ["id"], scope: "unconditional", name: "inline_pk_pkey", constraint: true }
  ])
  const again = Table.option({ kind: "primaryKey", columns: ["id"], name: "other" })
  expect(() => again(named as never)).toThrow("multiple primary keys")
})

test("dynamic key metadata observes the same constraints as literals", () => {
  expect(() => Table.make("empty", {} as Record<string, ReturnType<typeof Column.int>>)).toThrow("empty field set")
  expect(() => Table.make("two_keys", {
    ...Object.fromEntries(["id", "team"].map(k => [k, Column.int().pipe(Column.primaryKey)])),
    value: Column.text()
  })).toThrow("multiple primary keys")
  expect(() => child.pipe(Table.option({ kind: "unique", columns: [dynamic("id"), dynamic("id")] })))
    .toThrow("distinct")
  expect(() => child.pipe(Table.option({ kind: "unique", columns: ["id"], initiallyDeferred: Boolean(1) })))
    .toThrow("requires DEFERRABLE")
})

test("constraint names are compared after casing, independently of indexes", () => {
  const schema = Pg.Schema.make("app", { casing: { constraints: "snake_case" } })
  expect(() => schema.table("members", {
    id: Column.int().pipe(Column.unique.options({ name: "memberId" })),
    other: Column.int().pipe(Column.unique.options({ name: dynamic("member_id") }))
  })).toThrow("Duplicate physical name in constraints")
  expect(() => child.pipe(
    Table.option({ kind: "unique", columns: ["id"], name: dynamic("same") }),
    Table.option({ kind: "check", predicate: Query.literal(true), name: dynamic("same") })
  )).toThrow("Duplicate constraint")
  const legal = child.pipe(
    Table.option({ kind: "index", columns: ["id"], name: "same" }),
    Table.option({ kind: "check", predicate: Query.literal(true), name: "same" })
  )
  expect(legal[Table.OptionsSymbol]).toHaveLength(2)
})

test("foreign keys remain lazy and reject incompatible or mixed references", () => {
  let resolved = false
  const valid = Table.foreignKey(child, [child.id, child.team], () => {
    resolved = true
    return [parent.id, alias.team] as const
  })
  expect(resolved).toBeFalse()
  expect(renderer.render(Query.createTable(valid)).sql).toContain('references "parent" ("id", "team")')
  expect(resolved).toBeTrue()
  const scoped = Table.make("parent", fields, "archive")
  const malformed = (target: () => unknown) => renderer.render(Query.createTable(
    Table.foreignKey(child, [child.id, child.team], target as () => readonly [typeof parent.id, typeof parent.team])
  ))
  expect(() => malformed(() => [parent.id, alias.id])).toThrow("distinct")
  expect(() => malformed(() => [parent.id, scoped.team])).toThrow("Foreign key target columns must belong to the same table")
  expect(() => malformed(() => [parent.id, parent.name])).toThrow("Incompatible foreign key")
  const wrongInline = Table.make("inline", {
    id: Column.int().pipe(Column.references(() => parent.name as unknown as typeof parent.id))
  })
  expect(() => renderer.render(Query.createTable(wrongInline))).toThrow("Incompatible foreign key")
  const names: readonly [string, ...string[]] = ["id", "team"]
  const arity = child.pipe(Table.option({
    kind: "foreignKey", columns: names, references: () => ({ tableName: "parent", columns: ["id"] })
  }))
  expect(() => renderer.render(Query.createTable(arity))).toThrow("same number of columns")
})

test("PostgreSQL declared references need an immediate complete key unless managed externally", () => {
  const keyed = Table.primaryKey(parent, [parent.id, parent.team])
  expect(Pg.ForeignKey.references(keyed, t => [t.team, t.id])()).toEqual([keyed.team, keyed.id])
  expect(Pg.ForeignKey.references(parent, t => t.id, { key: "external" })()).toBe(parent.id)
  const dishonest = Pg.ForeignKey.references(parent as unknown as typeof keyed, t => [t.team, t.id])
  expect(() => dishonest()).toThrow("immediate primary key")
})

test("strict referential actions use each local field's nullability and default", () => {
  const target = Table.make("target", { id: Column.int().pipe(Column.primaryKey) })
  const action = (value: ForeignKey.ReferentialAction) => ForeignKey.make(
    (t: typeof child) => t.id, () => target.id
  ).pipe(ForeignKey.onDelete(value), ForeignKey.strictActions)
  const apply = (value: ForeignKey.ReferentialAction) => action(value)(child as never)
  expect(() => apply("setNull")).toThrow("required column")
  expect(() => apply("setDefault")).toThrow("required column")
  expect(() => apply("cascade")).not.toThrow()
})

test("foreign-key compatibility follows the direction of the PostgreSQL conversion", () => {
  const remote = Table.make("amounts", { value: Column.number().pipe(Column.primaryKey) })
  const local = Table.make("line_items", { id: Column.int() })
  const valid = Table.foreignKey(local, local.id, () => remote.value)
  expect(renderer.render(Query.createTable(valid)).sql).toContain('references "amounts" ("value")')
  const reversed = Table.foreignKey(remote, remote.value, () => local.id as unknown as typeof remote.value)
  expect(() => renderer.render(Query.createTable(reversed))).toThrow("Incompatible foreign key")
})
