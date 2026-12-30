// @ts-nocheck
import { describe, expect, test } from "bun:test"
import * as Schema from "effect/Schema"

import * as Mysql from "#mysql"
import * as Postgres from "#postgres"
import * as Sqlite from "#sqlite"
import * as Standard from "#standard"
import * as StdRoot from "#standard"
import * as Casing from "../../../packages/querybuilder/src/casing.ts"

describe("ddl rendering behavior", () => {
  test("standard table DDL uses each renderer's portable type spelling", () => {
    const assets = Standard.Table.make("assets", {
      id: Standard.Column.uuid().pipe(Standard.Column.primaryKey),
      size: Standard.Column.bigint(),
      ratio: Standard.Column.real(),
      payload: Standard.Column.blob()
    })
    const plan = Standard.Query.createTable(assets)

    expect(Standard.Renderer.make().render(plan).sql).toBe(
      'create table "assets" ("id" uuid not null, "size" bigint not null, "ratio" real not null, "payload" blob not null, primary key ("id"))'
    )
    expect(Postgres.Renderer.make().render(plan).sql).toBe(
      'create table "assets" ("id" uuid not null, "size" bigint not null, "ratio" real not null, "payload" bytea not null, primary key ("id"))'
    )
    expect(Mysql.Renderer.make().render(plan).sql).toBe(
      "create table `assets` (`id` char(36) not null, `size` bigint not null, `ratio` real not null, `payload` blob not null, primary key (`id`))"
    )
    expect(Sqlite.Renderer.make().render(plan).sql).toBe(
      'create table "assets" ("id" text not null, "size" bigint not null, "ratio" real not null, "payload" blob not null, primary key ("id"))'
    )
  })

  test("column DDL type overrides trust typed db type names without renderer-time validation", () => {
    const assets = StdRoot.Table.make("assets", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      metadata: StdRoot.Column.text().pipe(Postgres.Column.ddlType(""))
    })
    const plan = StdRoot.Query.createTable(assets)

    expect(Postgres.Renderer.make().render(plan).sql).toContain(
      '"metadata"  not null'
    )
  })

  test("postgres check constraints render row-local column references", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    }).pipe(
      StdRoot.Check.make("email_not_empty", (table) => StdRoot.Query.neq(table.email, ""))
    )

    const rendered = Postgres.Renderer.make().render(StdRoot.Query.createTable(users))

    expect(rendered.sql).toBe(
      'create table "users" ("id" uuid not null, "email" text not null, primary key ("id"), constraint "email_not_empty" check (("email" <> \'\')))'
    )
    expect(rendered.params).toEqual([])
  })

  test("postgres column JSON Schema checks resolve their column, name, and storage type", () => {
    const docs = StdRoot.Table.make("docs", {
      textPayload: StdRoot.Column.json(Schema.Unknown).pipe(
        Postgres.Column.checkJsonSchema({ schema: { type: "object" } }),
        StdRoot.Column.nullable
      ),
      binaryPayload: Postgres.Column.jsonb(Schema.Unknown).pipe(
        Postgres.Column.checkJsonSchema({
          schema: false,
          name: "ValidBinary",
          extensionSchema: 'DB"Extensions'
        })
      )
    }).pipe(Casing.withCasing({ columns: "snake_case", constraints: "snake_case" }))

    const rendered = Postgres.Renderer.make().render(StdRoot.Query.createTable(docs))
    expect(rendered.sql).toContain(
      `constraint "text_payload_json_schema_check" check ("json_matches_schema"('{"type":"object"}'::json, "text_payload"))`
    )
    expect(rendered.sql).toContain(
      `constraint "valid_binary" check ("DB""Extensions"."jsonb_matches_schema"('false'::json, "binary_payload"))`
    )
    expect(rendered.params).toEqual([])
  })

  test("postgres derives the JSON Schema check from the column codec's encoded shape", () => {
    const label = Schema.String.annotate({ identifier: "Label" })
    const codec = Schema.Struct({ label, quantity: Schema.NumberFromString }).pipe(
      Schema.encodeKeys({ quantity: "stored_quantity" })
    )
    const docs = StdRoot.Table.make("docs", {
      payload: Postgres.Column.jsonb(codec).pipe(Postgres.Column.checkJsonSchema({ extensionSchema: "extensions" }))
    })

    const rendered = Postgres.Renderer.make().render(StdRoot.Query.createTable(docs))
    expect(rendered.sql).toContain(`check ("extensions"."jsonb_matches_schema"(`)
    expect(rendered.sql).toContain(`"stored_quantity":{"type":"string"}`)
    expect(rendered.sql).toContain(`"$ref":"#/$defs/Label"`)
    expect(rendered.sql).toContain(`"$defs":{"Label":{"type":"string"}}`)
    expect(rendered.sql).toContain(`"$schema":"https://json-schema.org/draft/2020-12/schema"`)
    expect(rendered.params).toEqual([])
  })

  test("postgres JSON Schema checks inline escaped documents and quote extension identifiers", () => {
    const schema = { const: "O'Brien\\archive" }
    const docs = StdRoot.Table.make("docs", {
      data: StdRoot.Column.json(Schema.Unknown),
      binaryData: Postgres.Column.jsonb(Schema.Unknown).pipe(StdRoot.Column.nullable)
    }).pipe(
      Casing.withCasing({ columns: "snake_case" }),
      StdRoot.Check.make("docs_data_schema", (table) => Postgres.Json.matchesSchema(table.data, schema)),
      StdRoot.Check.make("docs_binary_data_schema", (table) =>
        Postgres.Jsonb.matchesSchema(table.binaryData, schema, { extensionSchema: 'DB"Extensions' }))
    )

    const rendered = Postgres.Renderer.make().render(StdRoot.Query.createTable(docs))
    const schemaSql = `'${JSON.stringify(schema).replace("'", "''")}'::json`
    expect(rendered.sql).toContain(`check ("json_matches_schema"(${schemaSql}, "data"))`)
    expect(rendered.sql).toContain(`check ("DB""Extensions"."jsonb_matches_schema"(${schemaSql}, "binary_data"))`)
    expect(rendered.params).toEqual([])
  })

  test("postgres JSON Schema checks bind the document in queries and require the PostgreSQL renderer", () => {
    const schema = { type: "object" }
    const docs = StdRoot.Table.make("docs", {
      data: StdRoot.Column.json(Schema.Unknown)
    }).pipe(
      StdRoot.Check.make("docs_data_schema", (table) => Postgres.Json.matchesSchema(table.data, schema))
    )
    const query = StdRoot.Query.select({ valid: Postgres.Json.matchesSchema(docs.data, schema) })
      .pipe(StdRoot.Query.from(docs))
    const pg = Postgres.Renderer.make().render(query)
    expect(pg.sql).toBe('select "json_matches_schema"($1::json, "docs"."data") as "valid" from "docs"')
    expect(pg.params).toEqual([JSON.stringify(schema)])
    expect(() => Sqlite.Renderer.make().render(StdRoot.Query.createTable(docs))).toThrow(
      "SQL expression requires the postgres renderer"
    )
  })

  test("table checks reject predicates that refer to a different row source", () => {
    const docs = StdRoot.Table.make("docs", { value: StdRoot.Column.text() })
    const other = StdRoot.Table.make("other", { value: StdRoot.Column.text() })

    expect(() => docs.pipe(StdRoot.Check.make("wrong_table", () => StdRoot.Query.eq(other.value, "ok"))))
      .toThrow("CHECK 'wrong_table' on 'docs' requires a row-local predicate")
    expect(() => docs.pipe(StdRoot.Check.make("subquery", StdRoot.Query.exists(
      StdRoot.Query.select({ value: other.value }).pipe(StdRoot.Query.from(other))
    )))).toThrow("CHECK 'subquery' on 'docs' requires a row-local predicate")
    expect(() => docs.pipe(StdRoot.Check.make("aggregate", (table) =>
      StdRoot.Query.gt(StdRoot.Function.count(table.value), 0))))
      .toThrow("CHECK 'aggregate' on 'docs' requires a row-local predicate")
  })

  test("mysql check constraints render row-local column references", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    }).pipe(
      StdRoot.Check.make("email_not_empty", (table) => StdRoot.Query.neq(table.email, ""))
    )

    const rendered = Mysql.Renderer.make().render(StdRoot.Query.createTable(users))

    expect(rendered.sql).toBe(
      "create table `users` (`id` char(36) not null, `email` text not null, primary key (`id`), constraint `email_not_empty` check ((`email` <> '')))"
    )
    expect(rendered.params).toEqual([])
  })

  test("check constraint modifiers preserve row-local callback resolution", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    }).pipe(
      StdRoot.Check.make("email_not_empty", (table) => StdRoot.Query.neq(table.email, "")).pipe(
        StdRoot.Check.named("email_present"),
        Postgres.Check.noInherit
      )
    )

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      'constraint "email_present" check (("email" <> \'\')) no inherit'
    )
  })

  test("DDL uses table-level casing for constraints and index names", () => {
    const usersBase = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      accountStatus: StdRoot.Column.text()
    })
    const users = usersBase.pipe(
      Casing.withCasing({
        columns: "snake_case",
        indexes: "snake_case",
        constraints: "snake_case"
      }),
      StdRoot.Check.make("AccountStatusCheck", StdRoot.Query.eq(usersBase.accountStatus, "active"))
    )

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      `constraint "account_status_check" check (("account_status" = 'active'))`
    )
    expect(Mysql.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      "constraint `account_status_check` check ((`account_status` = 'active'))"
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      `constraint "account_status_check" check (("account_status" = 'active'))`
    )
    expect(Postgres.Renderer.make().render(StdRoot.Query.createIndex(users, ["accountStatus"])).sql).toBe(
      `create index "users_account_status_idx" on "users" ("account_status")`
    )
    expect(Postgres.Renderer.make().render(StdRoot.Query.dropIndex(users, ["accountStatus"])).sql).toBe(
      `drop index "users_account_status_idx"`
    )
  })

  test("standard index DDL rejects unsupported existence modifiers", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })

    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createIndex(users, ["email"], { ifNotExists: true }))
    ).toThrow("Unsupported standard create index options")
    expect(() =>
      Standard.Renderer.make().render(Standard.Query.dropIndex(users, ["email"], { ifExists: true }))
    ).toThrow("Unsupported standard drop index options")
  })

  test("standard table DDL rejects unsupported existence modifiers", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })

    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createTable(users, { ifNotExists: true }))
    ).toThrow("Unsupported standard create table options")
    expect(() =>
      Standard.Renderer.make().render(Standard.Query.dropTable(users, { ifExists: true }))
    ).toThrow("Unsupported standard drop table options")
  })

  test("generated column expressions use table-level casing", () => {
    const users = StdRoot.Table.make("UserAccounts", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      displayName: StdRoot.Column.text(),
      normalizedName: StdRoot.Column.text().pipe(
        StdRoot.Column.generated(
          StdRoot.Function.coalesce(StdRoot.Query.column("displayName", StdRoot.Type.text()), "")
        )
      )
    }).pipe(
      Casing.withCasing({
        tables: "snake_case",
        columns: "snake_case"
      })
    )

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      'generated always as (coalesce("display_name", \'\')) stored'
    )
    expect(Mysql.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      "generated always as (coalesce(`display_name`, '')) stored"
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      'generated always as (coalesce("display_name", \'\')) stored'
    )
  })

  test("rejects identity columns where unsupported by the dialect", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.int().pipe(Postgres.Column.identityByDefault, StdRoot.Column.primaryKey)
    })

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toBe(
      'create table "users" ("id" int generated by default as identity not null, primary key ("id"))'
    )
    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createTable(users))
    ).toThrow("Unsupported standard identity column options")
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(users))
    ).toThrow("Unsupported mysql identity column options")
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(users))
    ).toThrow("Unsupported sqlite identity column options")
  })

  test("rejects array columns where unsupported by the dialect", () => {
    const docs = StdRoot.Table.make("docs", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      tags: StdRoot.Column.text().pipe(Postgres.Column.array())
    })

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(docs)).sql).toBe(
      'create table "docs" ("id" uuid not null, "tags" text[] not null, primary key ("id"))'
    )
    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createTable(docs))
    ).toThrow("Unsupported standard array column options")
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(docs))
    ).toThrow("Unsupported mysql array column options")
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(docs))
    ).toThrow("Unsupported sqlite array column options")
  })

  test("postgres and mysql DDL expressions inline literals instead of bind parameters", () => {
    const postgresUsersBase = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text().pipe(StdRoot.Column.default(StdRoot.Query.literal("guest@example.com")))
    })
    const postgresUsers = postgresUsersBase.pipe(
      StdRoot.Check.make("email_not_empty", StdRoot.Query.neq(postgresUsersBase.email, ""))
    )

    const mysqlUsersBase = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text().pipe(StdRoot.Column.default(StdRoot.Query.literal("guest@example.com")))
    })
    const mysqlUsers = mysqlUsersBase.pipe(
      StdRoot.Check.make("email_not_empty", StdRoot.Query.neq(mysqlUsersBase.email, ""))
    )

    const renderedPostgres = Postgres.Renderer.make().render(StdRoot.Query.createTable(postgresUsers))
    const renderedMysql = Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers))

    expect(renderedPostgres.sql).toContain("default 'guest@example.com'")
    expect(renderedPostgres.sql).toContain(`check (("email" <> ''))`)
    expect(renderedPostgres.params).toEqual([])

    expect(renderedMysql.sql).toContain("default ('guest@example.com')")
    expect(renderedMysql.sql).toContain("check ((`email` <> ''))")
    expect(renderedMysql.params).toEqual([])
  })

  test("rejects invalid foreign key actions at runtime", () => {
    const postgresOrgs = StdRoot.Table.make("orgs", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })

    const postgresMemberships = StdRoot.Table.make("memberships", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      orgId: StdRoot.Column.uuid().pipe(Postgres.Column.foreignKey({
        target: () => postgresOrgs.id,
        onDelete: "cascade; drop table orgs"
      } as never))
    })
    expect(() =>
      Postgres.Renderer.make().render(StdRoot.Query.createTable(postgresMemberships))
    ).toThrow("Foreign key action must be noAction, restrict, cascade, setNull, or setDefault")

    const mysqlMemberships = StdRoot.Table.make("memberships", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      orgId: StdRoot.Column.uuid()
    })
    ;(mysqlMemberships as any)[StdRoot.Table.OptionsSymbol] = [
      ...(mysqlMemberships as any)[StdRoot.Table.OptionsSymbol],
      {
        kind: "foreignKey",
        columns: ["orgId"],
        onUpdate: "restrict; drop table orgs",
        references: () => ({
          tableName: "orgs",
          columns: ["id"],
          knownColumns: ["id"]
        })
      }
    ]
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlMemberships))
    ).toThrow("Foreign key action must be noAction, restrict, cascade, setNull, or setDefault")

    const sqliteMemberships = StdRoot.Table.make("memberships", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey),
      orgId: StdRoot.Column.text()
    })
    ;(sqliteMemberships as any)[StdRoot.Table.OptionsSymbol] = [
      ...(sqliteMemberships as any)[StdRoot.Table.OptionsSymbol],
      {
        kind: "foreignKey",
        columns: ["orgId"],
        onDelete: "cascade; drop table orgs",
        references: () => ({
          tableName: "orgs",
          columns: ["id"],
          knownColumns: ["id"]
        })
      }
    ]
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteMemberships))
    ).toThrow("Foreign key action must be noAction, restrict, cascade, setNull, or setDefault")
  })

  test("foreign keys render referenced table casing metadata", () => {
    const organizations = StdRoot.Table.make("OrganizationAccounts", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      accountSlug: StdRoot.Column.text().pipe(StdRoot.Column.unique)
    }).pipe(
      Casing.withCasing({
        tables: "snake_case",
        columns: "snake_case"
      })
    )

    const memberships = StdRoot.Table.make("MembershipRecords", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      organizationId: StdRoot.Column.uuid().pipe(
        StdRoot.Column.references(() => organizations.id)
      ),
      organizationSlug: StdRoot.Column.text()
    }).pipe(
      Casing.withCasing({
        tables: "snake_case",
        columns: "snake_case"
      }),
      StdRoot.ForeignKey.make((table) => table.organizationSlug, () => organizations.accountSlug)
    )

    const rendered = Postgres.Renderer.make().render(StdRoot.Query.createTable(memberships))

    expect(rendered.sql).toContain(
      'foreign key ("organization_id") references "organization_accounts" ("id")'
    )
    expect(rendered.sql).toContain(
      'foreign key ("organization_slug") references "organization_accounts" ("account_slug")'
    )
  })

  test("mysql and sqlite DDL casing maps physical identifiers", () => {
    const organizations = StdRoot.Table.make("OrganizationAccounts", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      accountSlug: StdRoot.Column.text().pipe(StdRoot.Column.unique)
    }).pipe(
      Casing.withCasing({
        tables: "snake_case",
        columns: "snake_case"
      })
    )

    const membershipsBase = StdRoot.Table.make("MembershipRecords", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      organizationId: StdRoot.Column.uuid().pipe(
        StdRoot.Column.references(() => organizations.id)
      ),
      organizationSlug: StdRoot.Column.text(),
      createdAt: StdRoot.Column.datetime()
    }).pipe(
      Casing.withCasing({
        tables: "snake_case",
        columns: "snake_case",
        indexes: "snake_case"
      })
    )
    const memberships = membershipsBase.pipe(
      StdRoot.ForeignKey.make((table) => table.organizationSlug, () => organizations.accountSlug)
    )

    expect(Mysql.Renderer.make().render(StdRoot.Query.createTable(memberships)).sql).toContain(
      "create table `membership_records` (`id` char(36) not null, `organization_id` char(36) not null, `organization_slug` text not null, `created_at` datetime not null, primary key (`id`), foreign key (`organization_id`) references `organization_accounts` (`id`), foreign key (`organization_slug`) references `organization_accounts` (`account_slug`))"
    )
    expect(Mysql.Renderer.make().render(StdRoot.Query.createIndex(memberships, ["createdAt"])).sql).toBe(
      "create index `membership_records_created_at_idx` on `membership_records` (`created_at`)"
    )
    expect(Mysql.Renderer.make().render(StdRoot.Query.dropIndex(memberships, ["createdAt"])).sql).toBe(
      "drop index `membership_records_created_at_idx` on `membership_records`"
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.createTable(memberships)).sql).toContain(
      'create table "membership_records" ("id" text not null, "organization_id" text not null, "organization_slug" text not null, "created_at" datetime not null, primary key ("id"), foreign key ("organization_id") references "organization_accounts" ("id"), foreign key ("organization_slug") references "organization_accounts" ("account_slug"))'
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.createIndex(memberships, ["createdAt"])).sql).toBe(
      'create index "membership_records_created_at_idx" on "membership_records" ("created_at")'
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.dropIndex(memberships, ["createdAt"])).sql).toBe(
      'drop index "membership_records_created_at_idx"'
    )
  })

  test("rejects unknown table option kinds at render time", () => {
    const postgresUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(postgresUsers as any)[StdRoot.Table.OptionsSymbol] = [
      ...(postgresUsers as any)[StdRoot.Table.OptionsSymbol],
      { kind: "partition", columns: ["id"] }
    ]
    expect(() =>
      Postgres.Renderer.make().render(StdRoot.Query.createTable(postgresUsers))
    ).toThrow("Unsupported table option kind")

    const mysqlUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(mysqlUsers as any)[StdRoot.Table.OptionsSymbol] = [
      ...(mysqlUsers as any)[StdRoot.Table.OptionsSymbol],
      { kind: "partition", columns: ["id"] }
    ]
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers))
    ).toThrow("Unsupported table option kind")

    const sqliteUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey)
    })
    ;(sqliteUsers as any)[StdRoot.Table.OptionsSymbol] = [
      ...(sqliteUsers as any)[StdRoot.Table.OptionsSymbol],
      { kind: "partition", columns: ["id"] }
    ]
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteUsers))
    ).toThrow("Unsupported table option kind")
  })

  test("rejects malformed table option columns before rendering DDL", () => {
    const postgresUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(postgresUsers as any)[StdRoot.Table.OptionsSymbol] = [{
      kind: "primaryKey",
      columns: "id"
    }]

    const mysqlUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(mysqlUsers as any)[StdRoot.Table.OptionsSymbol] = [{
      kind: "primaryKey",
      columns: "id"
    }]

    const sqliteUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey)
    })
    ;(sqliteUsers as any)[StdRoot.Table.OptionsSymbol] = [{
      kind: "primaryKey",
      columns: "id"
    }]

    expect(() =>
      Postgres.Renderer.make().render(StdRoot.Query.createTable(postgresUsers))
    ).toThrow()
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers))
    ).toThrow()
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteUsers))
    ).toThrow()
  })

  test("ignores malformed table option entries without runtime validation", () => {
    const postgresUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(postgresUsers as any)[StdRoot.Table.OptionsSymbol] = [
      ...(postgresUsers as any)[StdRoot.Table.OptionsSymbol],
      null
    ]

    const mysqlUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(mysqlUsers as any)[StdRoot.Table.OptionsSymbol] = [
      ...(mysqlUsers as any)[StdRoot.Table.OptionsSymbol],
      null
    ]

    const sqliteUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey)
    })
    ;(sqliteUsers as any)[StdRoot.Table.OptionsSymbol] = [
      ...(sqliteUsers as any)[StdRoot.Table.OptionsSymbol],
      null
    ]

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(postgresUsers)).sql).toContain(
      'create table "users" ("id" uuid not null, primary key ("id"))'
    )
    expect(Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers)).sql).toContain(
      "create table `users` (`id` char(36) not null, primary key (`id`))"
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteUsers)).sql).toContain(
      'create table "users" ("id" text not null, primary key ("id"))'
    )
  })

  test("normalizes non-array table option metadata during DDL rendering", () => {
    const postgresUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid()
    })
    ;(postgresUsers as any)[StdRoot.Table.OptionsSymbol] = {
      kind: "primaryKey",
      columns: ["id"]
    }

    const mysqlUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid()
    })
    ;(mysqlUsers as any)[StdRoot.Table.OptionsSymbol] = {
      kind: "primaryKey",
      columns: ["id"]
    }

    const sqliteUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.text()
    })
    ;(sqliteUsers as any)[StdRoot.Table.OptionsSymbol] = {
      kind: "primaryKey",
      columns: ["id"]
    }

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(postgresUsers)).sql).toContain(
      'create table "users" ("id" uuid not null, primary key ("id"))'
    )
    expect(Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers)).sql).toContain(
      "create table `users` (`id` char(36) not null, primary key (`id`))"
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteUsers)).sql).toContain(
      'create table "users" ("id" text not null, primary key ("id"))'
    )
  })

  test("rejects malformed foreign key reference columns before rendering DDL", () => {
    const orgs = StdRoot.Table.make("orgs", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      orgId: StdRoot.Column.uuid()
    }).pipe(
      StdRoot.ForeignKey.make((table) => table.orgId, () => orgs.id)
    )
    ;(users as any)[StdRoot.Table.OptionsSymbol] = (users as any)[StdRoot.Table.OptionsSymbol].map((option: any) =>
      option.kind === "foreignKey"
        ? {
          ...option,
          references: () => ({
            tableName: "orgs",
            columns: "id",
            knownColumns: ["id"]
          })
        }
        : option
    )

    expect(() =>
      Postgres.Renderer.make().render(StdRoot.Query.createTable(users))
    ).toThrow()
  })

  test("foreign key renderers accept direct reference payload metadata", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      orgId: StdRoot.Column.uuid()
    })
    ;(users as any)[StdRoot.Table.OptionsSymbol] = [
      ...(users as any)[StdRoot.Table.OptionsSymbol],
      {
        kind: "foreignKey",
        columns: ["orgId"],
        references: {
          tableName: "orgs",
          columns: ["id"],
          knownColumns: ["id"]
        }
      }
    ]

    expect(Postgres.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      'references "orgs" ("id")'
    )
    expect(Mysql.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      "references `orgs` (`id`)"
    )
    expect(Sqlite.Renderer.make().render(StdRoot.Query.createTable(users)).sql).toContain(
      'references "orgs" ("id")'
    )
  })

  test("rejects malformed check constraints before rendering DDL", () => {
    const postgresUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(postgresUsers as any)[StdRoot.Table.OptionsSymbol] = [{
      kind: "check",
      name: "users_id_check"
    }]

    const mysqlUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    ;(mysqlUsers as any)[StdRoot.Table.OptionsSymbol] = [{
      kind: "check",
      name: 123,
      predicate: StdRoot.Query.eq(mysqlUsers.id, "user-id")
    }]

    const sqliteUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey)
    })
    ;(sqliteUsers as any)[StdRoot.Table.OptionsSymbol] = [{
      kind: "check",
      name: "users_id_check",
      predicate: "id is not null"
    }]

    expect(() =>
      Postgres.Renderer.make().render(StdRoot.Query.createTable(postgresUsers))
    ).toThrow()
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers))
    ).toThrow()
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteUsers))
    ).toThrow()
  })

  test("ddl builders trust typed clause kinds without renderer-time validation", () => {
    const queryAst = Symbol.for("effect-qb/QueryAst")

    const postgresUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    const postgresCreate = StdRoot.Query.createTable(postgresUsers, { ifNotExists: true })
    ;(postgresCreate as any)[queryAst].ddl.kind = "dropTable"
    expect(Postgres.Renderer.make().render(postgresCreate).sql).toBe(
      'create table if not exists "users" ("id" uuid not null, primary key ("id"))'
    )

    const mysqlUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    const mysqlCreate = StdRoot.Query.createTable(mysqlUsers, { ifNotExists: true })
    ;(mysqlCreate as any)[queryAst].ddl.kind = "dropTable"
    expect(Mysql.Renderer.make().render(mysqlCreate).sql).toBe(
      "create table if not exists `users` (`id` char(36) not null, primary key (`id`))"
    )

    const sqliteUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey)
    })
    const sqliteCreate = StdRoot.Query.createTable(sqliteUsers, { ifNotExists: true })
    ;(sqliteCreate as any)[queryAst].ddl.kind = "dropTable"
    expect(Sqlite.Renderer.make().render(sqliteCreate).sql).toBe(
      'create table if not exists "users" ("id" text not null, primary key ("id"))'
    )
  })

  test("rejects mysql unique constraints with unsupported postgres-only options", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text().pipe(StdRoot.Column.unique.options({
        nullsNotDistinct: true
      }))
    })

    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(users))
    ).toThrow("Unsupported mysql unique constraint options")
  })

  test("rejects sqlite unique constraints with unsupported postgres-only options", () => {
    const users = StdRoot.Table.make("users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text().pipe(StdRoot.Column.unique.options({
        deferrable: true,
        initiallyDeferred: true
      }))
    })

    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(users))
    ).toThrow("Unsupported sqlite unique constraint options")
  })

  test("rejects check constraints with unsupported postgres-only options", () => {
    const standardUsersBase = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })
    const standardUsers = standardUsersBase.pipe(
      StdRoot.Check.make(
        "email_not_empty",
        Standard.Query.neq(standardUsersBase.email, "")
      ).pipe(Postgres.Check.noInherit)
    )

    const mysqlUsersBase = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })
    const mysqlUsers = mysqlUsersBase.pipe(
      StdRoot.Check.make(
        "email_not_empty",
        StdRoot.Query.neq(mysqlUsersBase.email, "")
      ).pipe(Postgres.Check.noInherit)
    )

    const sqliteUsersBase = StdRoot.Table.make("users", {
      id: StdRoot.Column.text().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    })
    const sqliteUsers = sqliteUsersBase.pipe(
      StdRoot.Check.make(
        "email_not_empty",
        StdRoot.Query.neq(sqliteUsersBase.email, "")
      ).pipe(Postgres.Check.noInherit)
    )

    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createTable(standardUsers))
    ).toThrow("Unsupported standard check constraint options")
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers))
    ).toThrow("Unsupported mysql check constraint options")
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteUsers))
    ).toThrow("Unsupported sqlite check constraint options")
  })

  test("rejects non-portable constraint options where unsupported by the dialect", () => {
    const standardUniqueUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      email: StdRoot.Column.text()
    }).pipe(
      StdRoot.Unique.make((table) => table.email).pipe(Postgres.Unique.nullsNotDistinct)
    )
    const standardPrimaryUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid(),
      email: StdRoot.Column.text()
    }).pipe(
      StdRoot.PrimaryKey.make((table) => table.id).pipe(
        Postgres.PrimaryKey.deferrable,
        Postgres.PrimaryKey.initiallyDeferred
      )
    )
    const mysqlUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.uuid()
    }).pipe(
      StdRoot.PrimaryKey.make((table) => table.id).pipe(
        Postgres.PrimaryKey.deferrable,
        Postgres.PrimaryKey.initiallyDeferred
      )
    )
    const sqliteUsers = StdRoot.Table.make("users", {
      id: StdRoot.Column.text()
    }).pipe(
      StdRoot.PrimaryKey.make((table) => table.id).pipe(
        Postgres.PrimaryKey.deferrable,
        Postgres.PrimaryKey.initiallyDeferred
      )
    )
    const orgs = StdRoot.Table.make("orgs", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey)
    })
    const memberships = StdRoot.Table.make("memberships", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      orgId: StdRoot.Column.uuid()
    }).pipe(
      StdRoot.ForeignKey.make((table) => table.orgId, () => orgs.id).pipe(
        Postgres.ForeignKey.deferrable,
        Postgres.ForeignKey.initiallyDeferred
      )
    )
    const standardMemberships = StdRoot.Table.make("memberships", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      orgId: StdRoot.Column.uuid()
    }).pipe(
      StdRoot.ForeignKey.make((table) => table.orgId, () => orgs.id).pipe(
        Postgres.ForeignKey.deferrable,
        Postgres.ForeignKey.initiallyDeferred
      )
    )

    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createTable(standardUniqueUsers))
    ).toThrow("Unsupported standard unique constraint options")
    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createTable(standardPrimaryUsers))
    ).toThrow("Unsupported standard primary key constraint options")
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(mysqlUsers))
    ).toThrow("Unsupported mysql primary key constraint options")
    expect(() =>
      Sqlite.Renderer.make().render(StdRoot.Query.createTable(sqliteUsers))
    ).toThrow("Unsupported sqlite primary key constraint options")
    expect(() =>
      Mysql.Renderer.make().render(StdRoot.Query.createTable(memberships))
    ).toThrow("Unsupported mysql foreign key constraint options")
    expect(() =>
      Standard.Renderer.make().render(Standard.Query.createTable(standardMemberships))
    ).toThrow("Unsupported standard foreign key constraint options")
  })

  test("postgres drop index qualifies indexes for schema-scoped tables", () => {
    const analytics = Postgres.Schema.make("analytics")
    const events = analytics.table("events", {
      id: StdRoot.Column.uuid().pipe(StdRoot.Column.primaryKey),
      userId: StdRoot.Column.uuid()
    })

    const rendered = Postgres.Renderer.make().render(StdRoot.Query.dropIndex(events, ["userId"], {
      ifExists: true
    }))

    expect(rendered.sql).toBe(
      'drop index if exists "analytics"."events_userId_idx"'
    )
  })

})
