// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 2073-2083

// README.md:2073-2083
import * as Schema from "effect/Schema"
import { Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const payloadCodec = Schema.Struct({ quantity: Schema.NumberFromString })

const events = Table.make("events", {
  payload: Pg.Column.jsonb(payloadCodec).pipe(Pg.Column.checkJsonSchema())
})

export {};
