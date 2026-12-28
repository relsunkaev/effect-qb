import { Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const app = Pg.Schema.make("app")
const sequence = app.sequence("orders_id", {
  dataType: "bigint", increment: 5, min: 5n, max: "9223372036854775807", cache: 4
})
const id: "app.orders_id" = sequence.qualifiedName()
const publicId: "public_id" = Pg.sequence("public_id", { managed: false }).qualifiedName()
const custom: "reporting.counter" = Pg.sequence("counter", "reporting", { start: 12 }).qualifiedName()
const table = app.table("orders", {
  id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(sequence)))
})
const column: Pg.SequenceModel = Pg.Metadata.toSequenceModel(sequence)
Pg.Renderer.make().render(Query.insert(table, {}))
void [id, publicId, custom, column]

// @ts-expect-error PostgreSQL sequence types are signed integers.
Pg.sequence("orders_id", { dataType: "text" })
// @ts-expect-error No arbitrary SQL or decimal text in sequence definitions.
app.sequence("orders_id", { start: "current_value" })
// @ts-expect-error Setting cycle must be boolean.
Pg.sequence("orders_id", "app", { cycle: "true" })
// @ts-expect-error Schema names cannot be empty.
Pg.sequence("orders_id", "", { increment: 5 })
