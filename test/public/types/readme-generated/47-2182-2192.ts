// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 2182-2192

// README.md:2182-2192
import * as Schema from "effect/Schema"
import * as Pg from "effect-qb/postgres"

const app = Pg.Schema.make("app")
const codec = Schema.Struct({ quantity: Schema.NumberFromString })
export const payload = app.domain("event_payload",
  Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema())
)
export const deliveries = app.table("deliveries", { payload: payload.column() })

export {};
