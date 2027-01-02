import { describe, expect, test } from "bun:test"
import * as Schema from "effect/Schema"

import { Column, Type } from "#standard"
import * as Postgres from "#postgres"
import { runtimeSchemaForDbType } from "#internal/runtime/schema.ts"
import { jsonPrimitiveSchema, jsonValueSchema, lazySchema } from "#internal/runtime/value.ts"

describe("runtime value schemas", () => {
  test("constructs a schema only on first use", () => {
    let calls = 0
    const schema = lazySchema(() => {
      calls++
      return Schema.Number.check(Schema.isFinite())
    })
    expect(calls).toBe(0)
    expect(schema()).toBe(schema())
    expect(calls).toBe(1)
  })

  test("columns and runtime lookup share stable validated schemas", () => {
    const date = Column.date().schema
    expect(runtimeSchemaForDbType(Type.date())).toBe(date)
    expect(Column.date().schema).toBe(date)
    expect(Schema.is(date)("2024-02-29")).toBe(true)
    expect(Schema.is(date)("2023-02-29")).toBe(false)
    expect(Column.bigint().schema).toBe(Postgres.Column.int8().schema)
    expect(Column.datetime().schema).toBe(Column.timestamp().schema)
    expect(Postgres.Column.float4().schema).toBe(Postgres.Column.float8().schema)
    expect(Column.real().schema).toBe(Column.real().schema)
    expect(Schema.is(Column.real().schema)(Infinity)).toBe(false)
  })

  test("JsonValueSchema rejects non-finite numbers", () => {
    const isJsonValue = Schema.is(jsonValueSchema())

    expect(isJsonValue(Number.NaN)).toBe(false)
    expect(isJsonValue(Number.POSITIVE_INFINITY)).toBe(false)
    expect(isJsonValue(Number.NEGATIVE_INFINITY)).toBe(false)
  })

  test("JsonPrimitiveSchema rejects non-finite numbers", () => {
    const isJsonPrimitive = Schema.is(jsonPrimitiveSchema())

    expect(isJsonPrimitive(Number.NaN)).toBe(false)
    expect(isJsonPrimitive(Number.POSITIVE_INFINITY)).toBe(false)
    expect(isJsonPrimitive(Number.NEGATIVE_INFINITY)).toBe(false)
  })
})
