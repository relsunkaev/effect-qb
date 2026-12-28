import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as JsonSchema from "effect-qb/postgres/json-schema"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("pg_jsonschema checks stored strings and enforces an explicitly approved pattern", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const codec = Schema.Struct({ quantity: Schema.FiniteFromString }).pipe(
      Schema.encodeKeys({ quantity: "stored_quantity" })
    )
    const generated = JsonSchema.derive(codec)
    expect(generated.diagnostics.find(d => d.code === "numberFromString")?.path).toEqual(["stored_quantity"])
    const digits = yield* JsonSchema.deriveStrict(codec, {
      schema: {
        type: "object",
        required: ["stored_quantity"],
        properties: { stored_quantity: { type: "string", pattern: "^[0-9]+$" } }
      }
    })
    const extensionSchema = "qb_json_fidelity"
    const lines = Table.make("qb_checked_lines", {
      ordinary: Column.json(codec).pipe(Pg.Column.checkJsonSchema({ ...generated, extensionSchema })),
      digits: Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema({ ...digits, extensionSchema }))
    })
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_json_fidelity")
    yield* sql.unsafe("create extension pg_jsonschema with schema qb_json_fidelity")
    const executor = Pg.Executor.make()
    yield* executor.execute(Query.createTable(lines))

    // Write directly so neither column codec can reject the input before PostgreSQL sees it.
    const write = (ordinary: string, digits: string) =>
      sql.unsafe("insert into qb_checked_lines values ($1::json, $2::jsonb)", [ordinary, digits])
    const valid = '{"stored_quantity":"42"}'
    const invalid = '{"stored_quantity":"abc"}'
    yield* write(invalid, valid)
    const rows = yield* executor.execute(Query.select({
      stored: lines.ordinary.stored_quantity,
      decoded: lines.digits
    }).pipe(Query.from(lines)))
    expect(rows).toEqual([{ stored: "abc", decoded: { quantity: 42 } }])
    expect(Schema.decodeUnknownResult(codec)({ stored_quantity: "abc" })._tag).toBe("Failure")
    const failure = yield* Effect.flip(sql.withTransaction(write(valid, invalid)))
    expect(Pg.Errors.normalizePostgresDriverError(failure)).toMatchObject({
      condition: "check_violation", constraintName: "digits_json_schema_check"
    })
    const wrongType = yield* Effect.flip(sql.withTransaction(write('{"stored_quantity":42}', valid)))
    expect(Pg.Errors.normalizePostgresDriverError(wrongType)).toMatchObject({
      condition: "check_violation", constraintName: "ordinary_json_schema_check"
    })
    yield* executor.execute(Query.dropTable(lines))
    yield* sql.unsafe("drop schema qb_json_fidelity cascade")
  })))))
