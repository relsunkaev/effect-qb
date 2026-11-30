// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 2073-2091

// README.md:2073-2091
import * as Schema from "effect/Schema"
import { Check, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const payloadCodec = Schema.Struct({ quantity: Schema.NumberFromString })
const payloadSchema = {
  type: "object",
  properties: { quantity: { type: "string" } },
  required: ["quantity"]
}

const events = Table.make("events", {
  payload: Pg.Column.jsonb(payloadCodec)
}).pipe(
  Check.make("events_payload_schema", (table) =>
    Pg.Jsonb.matchesSchema(table.payload, payloadSchema, { extensionSchema: "extensions" }))
)

export {};
