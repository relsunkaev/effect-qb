import * as SqlClient from "effect/sql/SqlClient"
import { describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"

import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"

describe("postgres introspector", () => {
  test("does not collapse table identities that contain dots", async () => {
    const sql = {
      unsafe<Row extends object>(statement: string) {
        if (statement.includes("from pg_class c") && statement.includes("c.relkind = 'r'")) {
          return Effect.succeed([
            {
              schema_name: "tenant.a",
              table_name: "users",
              table_oid: 1
            },
            {
              schema_name: "tenant",
              table_name: "a.users",
              table_oid: 2
            }
          ] as unknown as ReadonlyArray<Row>)
        }
        if (statement.includes("from pg_catalog.pg_type t") || statement.includes("from pg_class v") ||
          statement.includes("from pg_catalog.pg_sequence s") || statement.includes("from pg_catalog.pg_extension e") ||
          statement.includes("from pg_catalog.pg_namespace")) {
          return Effect.succeed([] as ReadonlyArray<Row>)
        }
        if (statement.includes("from pg_attribute a")) {
          return Effect.succeed([
            {
              schema_name: "tenant.a",
              table_name: "users",
              table_oid: 1,
              attnum: 1,
              column_name: "id",
              ddl_type: "uuid",
              db_type_kind: "uuid",
              type_schema: "pg_catalog",
              type_kind: "b",
              nullable: false,
              has_default: false,
              default_sql: null,
              generated_sql: null,
              identity_generation: "",
              attcollation_oid: 0
            },
            {
              schema_name: "tenant",
              table_name: "a.users",
              table_oid: 2,
              attnum: 1,
              column_name: "slug",
              ddl_type: "text",
              db_type_kind: "text",
              type_schema: "pg_catalog",
              type_kind: "b",
              nullable: false,
              has_default: false,
              default_sql: null,
              generated_sql: null,
              identity_generation: "",
              attcollation_oid: 0
            }
          ] as unknown as ReadonlyArray<Row>)
        }
        if (statement.includes("from pg_constraint")) {
          return Effect.succeed([] as ReadonlyArray<Row>)
        }
        if (statement.includes("from pg_index")) {
          return Effect.succeed([] as ReadonlyArray<Row>)
        }
        if (statement.includes("from pg_collation c") && statement.includes("c.collname = 'default'")) {
          return Effect.succeed([{ oid: 0 }] as unknown as ReadonlyArray<Row>)
        }
        if (statement.includes("from pg_collation c")) {
          return Effect.succeed([] as ReadonlyArray<Row>)
        }
        throw new Error(`Unexpected introspector SQL: ${statement}`)
      }
    } as unknown as SqlClient.SqlClient

    const model = await Effect.runPromise(
      Effect.provideService(SqlClient.SqlClient)(introspectPostgresSchema(), sql)
    )

    expect(model.tables).toEqual([
      expect.objectContaining({
        schemaName: "tenant.a",
        name: "users",
        columns: [
          expect.objectContaining({
            name: "id"
          })
        ]
      }),
      expect.objectContaining({
        schemaName: "tenant",
        name: "a.users",
        columns: [
          expect.objectContaining({
            name: "slug"
          })
        ]
      })
    ])
  })

  test("groups domain checks by schema and name even without tables", async () => {
    const row = {
      schema_name: "billing", type_name: "Count", type_kind: "d", base_type: "integer",
      enum_label: null, nullable: true, default_sql: "1"
    }
    const sql = {
      unsafe(statement: string) {
        if (statement.includes("from pg_catalog.pg_type t")) {
          return Effect.succeed([
            { ...row, check_name: "min", check_sql: "VALUE > 0", validated: true },
            { ...row, check_name: "max", check_sql: "VALUE <= 100", validated: false },
            { ...row, schema_name: "other", check_name: null, check_sql: null, validated: null }
          ])
        }
        return Effect.succeed([])
      }
    } as unknown as SqlClient.SqlClient
    const model = await Effect.runPromise(introspectPostgresSchema().pipe(Effect.provideService(SqlClient.SqlClient, sql)))
    expect(model.domains).toEqual([
      {
        kind: "domain", managed: false, schemaName: "billing", name: "Count", baseType: "integer", nullable: true, defaultSql: "1",
        checks: [{ name: "min", sql: "VALUE > 0" }, { name: "max", sql: "VALUE <= 100", validated: false }]
      },
      {
        kind: "domain", managed: false, schemaName: "other", name: "Count", baseType: "integer", nullable: true, defaultSql: "1",
        checks: []
      }
    ])
  })

  test("rejects malformed catalog rows before building metadata", async () => {
    const sql = {
      unsafe<Row extends object>(statement: string) {
        if (statement.includes("from pg_class c") && statement.includes("c.relkind = 'r'")) {
          return Effect.succeed([
            {
              schema_name: "public",
              table_name: "users",
              table_oid: "not-an-oid"
            }
          ] as unknown as ReadonlyArray<Row>)
        }
        throw new Error(`Unexpected introspector SQL: ${statement}`)
      }
    } as unknown as SqlClient.SqlClient

    let failed = false
    try {
      await Effect.runPromise(
        Effect.provideService(SqlClient.SqlClient)(introspectPostgresSchema(), sql)
      )
    } catch (error) {
      failed = true
      expect(String(error)).toContain("table_oid")
    }
    expect(failed).toBe(true)
  })
})
