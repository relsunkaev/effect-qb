import * as Schema from "effect/Schema"
import { normalizeDbValue } from "../runtime/normalize.js"
import type * as Scalar from "../scalar.js"

/** VALUES and UNNEST take application inputs, even for expression-wrapped literals. */
export const assignmentInput = (dbType: Scalar.DbType.Any, schema: Schema.Top | undefined, nullable: boolean) => {
  const accepts = schema && Schema.is(schema)
  return (value: unknown) => {
    if (value === null && nullable) return null
    if (!schema || !accepts) return normalizeDbValue(dbType, value)
    if (accepts(value)) return value
    const normalized = normalizeDbValue(dbType, value)
    const application = Schema.toType(schema)
    if (application.ast !== schema.ast) {
      // Check the original input's shape before allowing normalization.
      // A padded string can satisfy Trim, even nested in an object, but a
      // stored string cannot stand in for a NumberFromString number.
      Schema.decodeUnknownSync(application as Schema.Codec<unknown, unknown>)(value, { disableChecks: true })
    }
    // Apply all schema checks to the normalized value.
    return Schema.decodeUnknownSync(schema as Schema.Codec<unknown, unknown>)(normalized)
  }
}
