// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 2199-2209, 2219-2229

// README.md:2199-2209
import * as Schema from "effect/Schema"
import { Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const payloadCodec = Schema.Struct({ quantity: Schema.NumberFromString })

const events = Table.make("events", {
  payload: Pg.Column.jsonb(payloadCodec).pipe(Pg.Column.checkJsonSchema())
})

{
  // README.md:2219-2229
  const quantity = Pg.Column.jsonb(payloadCodec).pipe(
    Pg.Column.checkJsonSchema({
      schema: {
        type: "object",
        required: ["quantity"],
        properties: { quantity: { type: "string", pattern: "^[0-9]+$" } }
      }
    })
  )
}

export {};
