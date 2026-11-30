// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 2114-2124

// README.md:2114-2124
import * as Schema from "effect/Schema"
import { Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const payloadCodec = Schema.Struct({ quantity: Schema.NumberFromString })
const payloadType = Pg.Type.domain("app.event_payload", Pg.Type.jsonb())
const deliveries = Table.make("deliveries", {
  payload: Pg.Column.custom(payloadCodec, payloadType)
})

export {};
