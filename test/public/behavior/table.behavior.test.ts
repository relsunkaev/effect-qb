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

  test("nullable columns in composite primary keys trust type-level constraints", () => {
    const memberships = Table.primaryKey((table) => [table.orgId, table.slug])(
      unsafeNever(StdRoot.Table.make("memberships", {
        orgId: StdRoot.Column.uuid(),
        slug: StdRoot.Column.text().pipe(StdRoot.Column.nullable)
      }))
    )

    expect(unsafeAny(memberships)[StdRoot.Table.TypeId].primaryKey).toEqual(["orgId", "slug"])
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
