import { expect, test } from "bun:test"
import { Errors } from "#postgres"

test("every PostgreSQL condition has a distinct, stable constructor and exact descriptor", () => {
  const names = new Set<string>()
  for (const descriptor of Object.values(Errors.postgresErrorCatalog).sort((a, b) => a.code.localeCompare(b.code))) {
    const { code, condition, tag, classCode, className, primaryFields } = descriptor
    const raw = { code, message: "example", position: "0" }
    const error = Errors.normalizePostgresDriverError(raw)
    const base = condition.split("_").map(word => word[0]!.toUpperCase() + word.slice(1)).join("") + "Error"
    const name = names.has(base) ? base + "_" + code : base
    names.add(name)
    expect(error).toBeInstanceOf(Errors.PostgresKnownErrorClass)
    expect(error).toMatchObject({ name, code, condition, classCode, className, _tag: tag, primaryFields, position: 0, raw })
    expect(error.constructor).toBe(Errors.normalizePostgresDriverError(raw).constructor)
    expect(error instanceof Errors.SerializationFailureError).toBe(code === "40001")
  }
  expect(names.size).toBe(262)
})
