import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { localTimeStringSchema, offsetTimeStringSchema } from "#internal/runtime/value.ts"
import { fromDriverValue } from "#internal/runtime/driver-value-mapping.ts"
import { Type } from "#standard"

test("native PostgreSQL time decoding preserves microseconds and the local-time contract", () => {
  const context = { dialect: "postgres", dbType: Type.time() }
  expect(fromDriverValue(0n, context)).toBe("00:00:00")
  expect(fromDriverValue(45_296_123_456n, context)).toBe("12:34:56.123456")
  expect(fromDriverValue(45_296_120_000n, context)).toBe("12:34:56.12")
  expect(fromDriverValue(86_399_999_999n, context)).toBe("23:59:59.999999")
  expect(() => fromDriverValue(-1n, context)).toThrow()
  expect(() => fromDriverValue(86_400_000_000n, context)).toThrow()
  expect(() => fromDriverValue(1n, { ...context, dialect: "sqlite" })).toThrow()
  expect(fromDriverValue(1n, { ...context, valueMappings: { time: { fromDriver: () => "custom" } } })).toBe("custom")
})

test("local time and offset schemas enforce each clock boundary independently", () => {
  const local = Schema.is(localTimeStringSchema())
  const offset = Schema.is(offsetTimeStringSchema())
  expect(local("23:59:59.999999")).toBe(true)
  for (const time of ["24:00:00", "00:60:00", "00:00:60"]) {
    expect(local(time)).toBe(false)
    expect(offset(time + "Z")).toBe(false)
  }
  for (const suffix of ["Z", "+00:00", "-23:59"]) expect(offset("00:00:00" + suffix)).toBe(true)
  for (const suffix of ["+24:00", "-00:60"]) expect(offset("00:00:00" + suffix)).toBe(false)
})
