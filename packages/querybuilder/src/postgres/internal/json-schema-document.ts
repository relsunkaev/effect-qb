import { META_SCHEMA_URI_DRAFT_2020_12 } from "effect/JsonSchema"
import * as Schema from "effect/Schema"

export type JsonSchema = Readonly<Record<string, unknown>> | boolean

// Keep automatic CHECK generation independent of the opt-in diagnostic traversal.
export const deriveJsonSchema = (codec: Schema.Top) => {
  const { schema, definitions } = Schema.toJsonSchemaDocument(Schema.toEncoded(codec))
  return {
    ...schema,
    $schema: META_SCHEMA_URI_DRAFT_2020_12,
    $defs: definitions
  } as const
}
