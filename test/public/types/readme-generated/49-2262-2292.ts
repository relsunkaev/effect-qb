// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 2262-2272, 2282-2292

// README.md:2262-2272
import * as Schema from "effect/Schema"
import { Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const payloadCodec = Schema.Struct({ quantity: Schema.NumberFromString })

const events = Table.make("events", {
  payload: Pg.Column.jsonb(payloadCodec).pipe(Pg.Column.checkJsonSchema())
})

{
  // README.md:2282-2292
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
