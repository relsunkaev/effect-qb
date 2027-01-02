import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import { valueKeyOfLiteral, type RuntimeContext } from "./predicate/runtime.js"
import { primitiveTag } from "./runtime/value.js"
import { isJsonDbType } from "./runtime/driver-value-mapping.js"
import { hasTransformedJsonField } from "./runtime/schema.js"
import type { ExpressionMetadata } from "./projection-model.js"

/** Predicate paths escape dots and backslashes in literal JSON object keys. */
const jsonPath = (key: string): string[] => {
  const segments: string[] = []
  let current = ""
  for (let i = 0; i < key.length; i++) {
    if (key[i] === ".") {
      segments.push(current)
      current = ""
    } else {
      if (key[i] === "\\") i++
      current += key[i]
    }
  }
  return [...segments, current]
}

const jsonMatches = (value: unknown, path: readonly string[], allowed: ReadonlySet<string>): boolean => {
  for (const part of path) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return false
    value = (value as Record<string, unknown>)[part]
  }
  return value !== undefined && value !== null && allowed.has(valueKeyOfLiteral(String(value)))
}

// Share immutable results by identity. Keep parameter-specific filters local to each plan.
export const cachedResult = <A extends object>(derive: (input: A) => A) => {
  const cache = new WeakMap<A, A>()
  return (input: A): A => {
    let result = cache.get(input)
    if (!result) {
      result = derive(input)
      cache.set(input, result)
    }
    return result
  }
}

export const applicationType = /*#__PURE__*/ cachedResult<Schema.Top>(Schema.toType)
export const nullableType = /*#__PURE__*/ cachedResult<Schema.Top>(Schema.NullOr)

// A single equality admits one literal key. Reuse the verified primitive
// across rows, but always recheck mutable values such as dates.
export const singleLiteralCheck = (expected: string) => {
  let matched: unknown = NaN
  return (value: unknown) => {
    if (value === matched) return true
    const key = valueKeyOfLiteral(value)
    if (key === "unknown") return true
    if (key !== expected) return false
    if (typeof value !== "object") matched = value
    return true
  }
}

const literalCheck = (allowed?: ReadonlySet<string>, excluded?: ReadonlySet<string>) => {
  if (allowed || excluded) return (value: unknown) => {
    const literal = valueKeyOfLiteral(value)
    return literal === "unknown" || ((!allowed || allowed.has(literal)) && !excluded?.has(literal))
  }
}

export const columnResultSchema = (
  column: ExpressionMetadata,
  key: string | undefined,
  facts: RuntimeContext,
  nullability: ExpressionMetadata["nullability"],
  inherited?: Schema.Top
): Schema.Top => {
  if (nullability === "always") return Schema.Null
  const json = isJsonDbType(column.dbType)
  // The application row is already decoded. Avoid repeating codec transformations.
  const value = inherited ?? applicationType(column.codec)
  let schema: Schema.Top = value
  if (nullability === "maybe") schema = nullableType(value)
  else if ((inherited || !primitiveTag(column.codec)) && Schema.is(value)(null) && (!json || !Schema.is(column.codec)(null))) {
    schema = value.check(Schema.makeFilter((input) => input !== null))
  }
  if (key === undefined) return schema

  const check = literalCheck(facts.literalSets.get(key), facts.neqLiterals.get(key))
  if (check) schema = schema.check(Schema.makeFilter(check))
  if (json) {
    const prefix = key + "#json:"
    for (const [fact, values] of facts.literalSets) {
      if (!fact.startsWith(prefix)) continue
      const path = jsonPath(fact.slice(prefix.length))
      // Re-encoding 42 cannot recover an original string such as "0042".
      if (hasTransformedJsonField(column.codec.ast, path)) continue
      // SQL compares encoded keys. A codec may rename or transform a discriminator.
      const encode = Schema.encodeUnknownExit(column.codec as Schema.Encoder<unknown>)
      schema = schema.check(Schema.makeFilter((input) => {
        if (jsonMatches(input, path, values)) return true
        const stored = encode(input)
        return Exit.isSuccess(stored) && jsonMatches(stored.value, path, values)
      }))
    }
  }
  return schema
}
