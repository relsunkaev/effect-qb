import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import { valueKeyOfLiteral, type RuntimeContext } from "./predicate/runtime.js"
import { isJsonDbType } from "./runtime/driver-value-mapping.js"
import { hasTransformedJsonField } from "./runtime/schema.js"
import { setProjectionPath } from "./projections.js"
import type { ExpressionMetadata, ProjectionColumn } from "./projection-model.js"

const nestedStruct = (fields: Record<string, unknown>): Schema.Top =>
  Schema.Struct(Object.fromEntries(Object.entries(fields).map(([name, value]) =>
    [name, Schema.isSchema(value) ? value : nestedStruct(value as Record<string, unknown>)]
  )))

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

export const columnResultSchema = (
  column: ExpressionMetadata,
  key: string | undefined,
  facts: RuntimeContext,
  inherited?: Schema.Top
): Schema.Top => {
  const { nullability } = column
  if (nullability === "always") return Schema.Null
  const json = isJsonDbType(column.dbType)
  // The application row is already decoded. Avoid repeating codec transformations.
  const value = inherited ?? Schema.toType(column.codec)
  let schema: Schema.Top = value
  if (nullability === "maybe") schema = Schema.NullOr(value)
  else if (Schema.is(value)(null) && (!json || !Schema.is(column.codec)(null))) {
    schema = value.check(Schema.makeFilter((input) => input !== null))
  }
  if (key === undefined) return schema

  const allowed = facts.literalSets.get(key)
  const excluded = facts.neqLiterals.get(key)
  if (allowed || excluded) {
    schema = schema.check(Schema.makeFilter((value) => {
      const literal = valueKeyOfLiteral(value)
      return literal === "unknown" || ((!allowed || allowed.has(literal)) && !excluded?.has(literal))
    }))
  }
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

export const buildResultSchema = <Row>(columns: readonly ProjectionColumn[]): Schema.Codec<Row> => {
  const fields: Record<string, unknown> = {}
  for (const column of columns) setProjectionPath(fields, column.path, column.resultSchema)
  return nestedStruct(fields) as Schema.Codec<Row>
}
