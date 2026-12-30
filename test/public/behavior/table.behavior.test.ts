import { describe, expect, test } from "bun:test"
import { pipe } from "effect/Function"
import * as Schema from "effect/Schema"

import * as Mysql from "#mysql"
import * as Postgres from "#postgres"
import * as Sqlite from "#sqlite"
import { Scalar as Expression, Function as F, Query as Q, Table } from "#standard"
import { Column as C } from "#postgres"
import { unsafeAny, unsafeNever } from "../../helpers/unsafe.ts"
import * as StdRoot from "#standard"
import * as Casing from "../../../packages/querybuilder/src/casing.ts"

describe("table behavior", () => {
  test("renders table-first selectors through mixed standalone pipes", () => {
    const organizations = Table.make("organizations", { id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey) })
    const memberships = pipe(
      Table.make("GroupMembers", {
        orgId: StdRoot.Column.text(),
        userId: StdRoot.Column.text(),
        displayName: StdRoot.Column.text()
      }),
      (table) => StdRoot.PrimaryKey.make(table, (row) => [row.orgId, row.userId]),
      Casing.withCasing("snake_case"),
      (table) => StdRoot.Unique.make(table, [table.orgId, table.displayName]),
      (table) => StdRoot.ForeignKey.make(table, table.orgId, () => organizations.id),
      (table) => StdRoot.Index.make(table, (row) => row.userId),
      (table) => StdRoot.Check.make(table, "display_name_present", (row) => Q.neq(row.displayName, ""))
    )

    const ddl = Postgres.Renderer.make().render(Q.createTable(memberships)).sql
    expect(ddl).toContain('create table "group_members"')
    expect(ddl).toContain('primary key ("org_id", "user_id")')
    expect(ddl).toContain('unique ("org_id", "display_name")')
    expect(ddl).toContain('foreign key ("org_id") references "organizations" ("id")')
    expect(ddl).toContain(`check (("display_name" <> ''))`)
    expect(memberships[Table.OptionsSymbol]).toContainEqual({ kind: "index", columns: ["userId"] })
  })

  test("conflicting inline and table-level primary keys trust table-level declarations", () => {
    const memberships = StdRoot.Table.make("memberships", {
      orgId: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      userId: StdRoot.Column.uuid(),
      role: StdRoot.Column.text()
    }).pipe(
      Table.primaryKey((table) => [table.orgId, table.userId])
    )

    expect(unsafeAny(memberships)[StdRoot.Table.TypeId].primaryKey).toEqual(["orgId", "userId"])
  })

  test("multiple table-level primary key declarations trust the first declaration", () => {
    const memberships = StdRoot.Table.make("memberships", {
      orgId: StdRoot.Column.uuid(),
      userId: StdRoot.Column.uuid()
    }).pipe(
      Table.primaryKey((table) => table.orgId),
      Table.primaryKey((table) => table.userId)
    )

    expect(unsafeAny(memberships)[StdRoot.Table.TypeId].primaryKey).toEqual(["orgId"])
  })

  test("supports composite primary keys and preserves declared column order", () => {
    const memberships = StdRoot.Table.make("memberships", {
      orgId: StdRoot.Column.uuid(),
      userId: StdRoot.Column.uuid(),
      role: StdRoot.Column.text()
    }).pipe(
      Table.primaryKey((table) => [table.orgId, table.userId]),
      Table.index((table) => [table.role, table.orgId])
    )

    expect(unsafeAny(memberships)[StdRoot.Table.TypeId].primaryKey).toEqual(["orgId", "userId"])
    expect(unsafeAny(memberships)[StdRoot.Table.OptionsSymbol]).toEqual([
      { kind: "primaryKey", columns: ["orgId", "userId"] },
      { kind: "index", columns: ["role", "orgId"] }
    ])
    expect(Schema.decodeUnknownSync(StdRoot.Table.updateSchema(memberships))({
      role: "admin",
      orgId: "ignored"
    })).toEqual({
      role: "admin"
    })
  })

  test("named primary keys preserve column order, deferral and the update schema", () => {
    const { Column, Index, PrimaryKey } = StdRoot
    const memberships = Table.make("memberships", {
      user: Column.int(),
      org: Column.int(),
      note: Column.text().pipe(Column.nullable)
    }).pipe(
      Index.make(t => t.note),
      PrimaryKey.make(t => [t.org, t.user], PrimaryKey.named("membership_pk"), Postgres.PrimaryKey.initiallyDeferred)
    )
    expect(memberships[Table.OptionsSymbol]).toContainEqual({
      kind: "primaryKey", columns: ["org", "user"], name: "membership_pk", deferrable: true, initiallyDeferred: true
    })
    expect(Schema.decodeUnknownSync(Table.updateSchema(memberships))({
      org: 2, user: 3, note: null
    })).toEqual({ note: null })
  })

  test("schema tables apply a named primary key after other options in declaration order", () => {
    const { Column, Index, PrimaryKey, Unique } = StdRoot
    const entries = Postgres.Schema.make("app").table("entries", {
      id: Column.int(),
      slug: Column.text(),
      note: Column.text().pipe(Column.nullable)
    }, Index.make(t => t.note), Unique.make(t => t.slug), PrimaryKey.make(t => t.id, PrimaryKey.named("entries_pk")))
    expect(entries[Table.OptionsSymbol]).toEqual([
      { kind: "index", columns: ["note"] },
      { kind: "unique", columns: ["slug"] },
      { kind: "primaryKey", columns: ["id"], name: "entries_pk" }
    ])
    expect(Schema.decodeUnknownSync(Table.updateSchema(entries))({ id: 1, slug: "a", note: null }))
      .toEqual({ slug: "a", note: null })
  })

  test("conditional indexes leave a following named key in both update schemas", () => {
    const { Column, Index, PrimaryKey } = StdRoot
    const app = Postgres.Schema.make("app")
    const fields = { id: Column.int(), note: Column.text().pipe(Column.nullable) }
    const base = app.table("entries", fields)
    const index = Index.make((t: typeof base) => t.note)
    for (const indexed of [true, false]) {
      const entries = app.table("entries", fields,
        ...(indexed ? [index] as const : [] as const),
        PrimaryKey.make(t => t.id, PrimaryKey.named("entries_pk"))
      )
      expect(entries[Table.OptionsSymbol].map(option => option.kind))
        .toEqual(indexed ? ["index", "primaryKey"] : ["primaryKey"])
      expect(Schema.decodeUnknownSync(Table.updateSchema(entries))({ id: 1, note: null })).toEqual({ note: null })
    }
  })

  test("composite foreign keys resolve lazily and accept aliases of one physical table", () => {
    const { Column, ForeignKey } = StdRoot
    const fields = { tenant: Column.int(), id: Column.int() }
    const children = Table.make("children", fields).pipe(
      ForeignKey.make(t => [t.tenant, t.id], () => [parents.tenant, alias.id])
    )
    const parents = Table.make("parents", fields)
    const alias = Table.alias(parents, "parent_alias")
    expect(Postgres.Renderer.make().render(Q.createTable(children)).sql)
      .toContain('foreign key ("tenant", "id") references "parents" ("tenant", "id")')
  })

  test("every renderer rejects mixed foreign key targets after type erasure", () => {
    const { Column, ForeignKey } = StdRoot
    const fields = { tenant: Column.int(), id: Column.int() }
    const parents = Table.make("parentRows", fields)
    const other = Table.make("other", fields)
    const archive = Postgres.Schema.make("archive").table("parentRows", fields)
    const renamed = parents.pipe(Casing.withCasing("snake_case"))
    const error = "Foreign key target columns must belong to the same table"
    for (const target of [other.id, archive.id, renamed.id]) {
      const children = Table.make("children", fields).pipe(
        ForeignKey.make(t => [t.tenant, t.id], () => [parents.tenant, unsafeNever(target)])
      )
      const ddl = Q.createTable(children)
      expect(() => Postgres.Renderer.make().render(ddl)).toThrow(error)
      expect(() => Mysql.Renderer.make().render(ddl)).toThrow(error)
      expect(() => Sqlite.Renderer.make().render(ddl)).toThrow(error)
    }
    const first = Table.alias(parents, "p")
    const second = Table.alias(other, "p")
    const children = Table.make("children", fields)
    const invalid = ForeignKey.make(children, [children.tenant, children.id], () => [first.tenant, unsafeNever(second.id)])
    expect(() => Postgres.Renderer.make().render(Q.createTable(invalid))).toThrow(error)
  })

  test("primary keys reject nullable columns even when callers erase types", () => {
    const { Column, PrimaryKey } = StdRoot
    const optional = Column.text().pipe(Column.nullable)
    const key = Column.text().pipe(Column.primaryKey)
    expect(() => Column.primaryKey(unsafeNever(optional))).toThrow("A primary key column cannot be nullable")
    expect(() => Column.nullable(unsafeNever(key))).toThrow("A primary key column cannot be nullable")

    const memberships = Table.make("memberships", { orgId: Column.uuid(), slug: optional })
    const error = "Primary key column 'memberships.slug' cannot be nullable"
    expect(() => Table.primaryKey(memberships, unsafeNever(memberships.slug))).toThrow(error)
    expect(() => PrimaryKey.make((table) => [table.orgId, table.slug])(unsafeNever(memberships))).toThrow(error)
    expect(() => memberships.pipe(PrimaryKey.make(
      t => [t.orgId, unsafeNever(t.slug)], PrimaryKey.named("membership_pk"), Postgres.PrimaryKey.deferrable
    ))).toThrow(error)
    expect(memberships[Table.TypeId].primaryKey).toEqual([])
    expect(Table.primaryKey(memberships, memberships.orgId)[Table.TypeId].primaryKey).toEqual(["orgId"])
  })

  test("table options reject captured columns from another table with the same field names", () => {
    const fields = { id: StdRoot.Column.int(), tenant: StdRoot.Column.text() }
    const entries = Table.make("entries", fields)
    const others = Table.make("others", fields)
    const key = Table.primaryKey(() => entries.id)
    expect(entries.pipe(key)[Table.TypeId].primaryKey).toEqual(["id"])
    expect(() => others.pipe(unsafeAny(key))).toThrow("does not belong to table 'others'")
    for (const option of [
      Table.primaryKey(() => [entries.tenant, others.id] as const),
      Table.index(() => others.id),
      Table.unique(() => others.id),
      Table.foreignKey(() => others.id, () => entries.id)
    ]) {
      expect(() => entries.pipe(unsafeAny(option))).toThrow("does not belong to table 'entries'")
    }
    const archived = Postgres.Schema.make("archive").table("entries", fields)
    expect(() => archived.pipe(key)).toThrow("does not belong to table 'entries'")
    const index = Table.index((t: typeof entries) => t.id)
    for (const modifier of [
      Postgres.Index.key(() => archived.id),
      Postgres.Index.keys(() => [{ column: entries.id }, { column: archived.tenant }]),
      Postgres.Index.include(() => archived.tenant)
    ]) {
      expect(() => entries.pipe(unsafeAny(index.pipe(unsafeAny(modifier))))).toThrow("does not belong to table 'entries'")
    }
    expect(() => entries.pipe(index.pipe(Postgres.Index.key(t => t.tenant)))).not.toThrow()
    const reusable = Table.primaryKey(t => t.id)
    expect(others.pipe(reusable)[Table.TypeId].primaryKey).toEqual(["id"])
  })

  test("aliasing an alias preserves the physical base table and normalized options", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      slug: StdRoot.Column.text().pipe(C.unique),
      email: StdRoot.Column.text()
    }).pipe(
      Table.index((table) => [table.email, table.slug])
    )

    const onceAliased = StdRoot.Table.alias(users, "u1")
    const twiceAliased = unsafeAny(StdRoot.Table.alias(unsafeNever(onceAliased), "u2"))

    expect(twiceAliased[StdRoot.Table.TypeId]).toMatchObject({
      name: "u2",
      baseName: "users",
      kind: "alias",
      primaryKey: ["id"]
    })
    expect(unsafeAny(twiceAliased)[StdRoot.Table.OptionsSymbol]).toEqual(unsafeAny(users)[StdRoot.Table.OptionsSymbol])
  })

  test("schema helpers and legacy schema facade work for aliases", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text(),
      bio: StdRoot.Column.text().pipe(StdRoot.Column.nullable)
    })
    const aliasedUsers = StdRoot.Table.alias(users, "u")
    const id = "550e8400-e29b-41d4-a716-446655440000"

    const select = StdRoot.Table.selectSchema(aliasedUsers)
    expect(aliasedUsers.schemas.select).toBe(select)
    expect(StdRoot.Table.insertSchema(aliasedUsers)).toBe(aliasedUsers.schemas.insert)
    expect(StdRoot.Table.updateSchema(aliasedUsers)).toBe(aliasedUsers.schemas.update)
    expect(Schema.decodeUnknownSync(select)({
      id,
      email: "alice@example.com",
      bio: null
    })).toEqual({
      id,
      email: "alice@example.com",
      bio: null
    })
  })

  test("factory and class tables derive the same runtime schemas for equivalent definitions", () => {
    const factoryUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey, StdRoot.Column.generated(Q.literal("generated-user-id"))),
      email: StdRoot.Column.text().pipe(C.unique),
      bio: StdRoot.Column.text().pipe(StdRoot.Column.nullable),
      createdAt: StdRoot.Column.timestamp().pipe(StdRoot.Column.default(Postgres.Function.localTimestamp()))
    }).pipe(
      Table.index((table) => table.email)
    )

    class ClassUsers extends StdRoot.Table.Class<ClassUsers>("users")({
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey, StdRoot.Column.generated(Q.literal("generated-user-id"))),
      email: StdRoot.Column.text().pipe(C.unique),
      bio: StdRoot.Column.text().pipe(StdRoot.Column.nullable),
      createdAt: StdRoot.Column.timestamp().pipe(StdRoot.Column.default(Postgres.Function.localTimestamp()))
    }) {
      static override readonly [StdRoot.Table.options] = [Table.index((table) => table.email)]
    }

    const input = {
      email: "alice@example.com",
      bio: null
    }

    expect(Schema.decodeUnknownSync(StdRoot.Table.insertSchema(factoryUsers))(input)).toEqual(
      Schema.decodeUnknownSync(StdRoot.Table.insertSchema(ClassUsers))(input)
    )
    expect(Schema.decodeUnknownSync(StdRoot.Table.updateSchema(factoryUsers))({
      bio: null
    })).toEqual(
      Schema.decodeUnknownSync(StdRoot.Table.updateSchema(ClassUsers))({
        bio: null
      })
    )
    expect(unsafeAny(factoryUsers)[StdRoot.Table.OptionsSymbol]).toEqual(unsafeAny(ClassUsers)[StdRoot.Table.OptionsSymbol])
  })

  test("mysql and sqlite table modules expose schema helpers", () => {
    const mysqlUsers = StdRoot.Table.make("mysql_users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text(),
      bio: StdRoot.Column.text().pipe(StdRoot.Column.nullable)
    })
    const sqliteUsers = StdRoot.Table.make("sqlite_users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text(),
      bio: StdRoot.Column.text().pipe(StdRoot.Column.nullable)
    })
    const id = "550e8400-e29b-41d4-a716-446655440000"

    expect(Schema.decodeUnknownSync(StdRoot.Table.selectSchema(mysqlUsers))({
      id,
      email: "mysql@example.com",
      bio: null
    })).toEqual({
      id,
      email: "mysql@example.com",
      bio: null
    })
    expect(Schema.decodeUnknownSync(StdRoot.Table.insertSchema(mysqlUsers))({
      id,
      email: "mysql@example.com"
    })).toEqual({
      id,
      email: "mysql@example.com"
    })
    expect(Schema.decodeUnknownSync(StdRoot.Table.updateSchema(mysqlUsers))({
      id,
      bio: null
    })).toEqual({
      bio: null
    })

    expect(Schema.decodeUnknownSync(StdRoot.Table.selectSchema(sqliteUsers))({
      id: "sqlite-user-id",
      email: "sqlite@example.com",
      bio: null
    })).toEqual({
      id: "sqlite-user-id",
      email: "sqlite@example.com",
      bio: null
    })
    expect(Schema.decodeUnknownSync(StdRoot.Table.insertSchema(sqliteUsers))({
      id: "sqlite-user-id",
      email: "sqlite@example.com"
    })).toEqual({
      id: "sqlite-user-id",
      email: "sqlite@example.com"
    })
    expect(Schema.decodeUnknownSync(StdRoot.Table.updateSchema(sqliteUsers))({
      id: "ignored",
      bio: null
    })).toEqual({
      bio: null
    })
  })

  test("column schema pipes feed derived table schemas", () => {
    const events = StdRoot.Table.make("events", {
      happenedOn: StdRoot.Column.date().pipe(StdRoot.Column.schema(Schema.DateFromString))
    })

    const decoded = Schema.decodeUnknownSync(StdRoot.Table.selectSchema(events))({
      happenedOn: "2026-03-20"
    })

    expect(decoded.happenedOn).toBeInstanceOf(Date)
    expect(decoded.happenedOn.toISOString()).toBe("2026-03-20T00:00:00.000Z")
  })

  test("column brand can be applied inline before table binding", () => {
    const accounts = StdRoot.Table.make("inline_accounts", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey, StdRoot.Column.brand),
      nickname: StdRoot.Column.text().pipe(StdRoot.Column.nullable, StdRoot.Column.brand)
    })

    expect(Schema.decodeUnknownSync(StdRoot.Table.selectSchema(accounts))({
      id: "550e8400-e29b-41d4-a716-446655440000",
      nickname: null
    })).toEqual(unsafeAny({
      id: "550e8400-e29b-41d4-a716-446655440000",
      nickname: null
    }))
  })

  test("brands derived from aliases stay plain strings at runtime", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })
    const aliasedUsers = StdRoot.Table.alias(users, "u")
    const id = "550e8400-e29b-41d4-a716-446655440000"

    expect(Schema.decodeUnknownSync(unsafeAny(users.id.pipe(StdRoot.Column.brand).schema))(id)).toBe(id)
    expect(Schema.decodeUnknownSync(unsafeAny(aliasedUsers.id.pipe(StdRoot.Column.brand).schema))(id)).toBe(id)
  })

  test("array columns can opt into nullable elements", () => {
    const strict = StdRoot.Table.make("strict_events", {
      tags: StdRoot.Column.text().pipe(C.array())
    })
    const relaxed = StdRoot.Table.make("relaxed_events", {
      tags: StdRoot.Column.text().pipe(C.array({ nullableElements: true }))
    })

    expect(() => Schema.decodeUnknownSync(StdRoot.Table.selectSchema(strict))({
      tags: ["alpha", null]
    })).toThrow()

    expect(Schema.decodeUnknownSync(StdRoot.Table.selectSchema(relaxed))({
      tags: ["alpha", null]
    })).toEqual({
      tags: ["alpha", null]
    })
  })
})
