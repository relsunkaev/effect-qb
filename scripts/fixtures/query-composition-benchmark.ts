import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

const events = Table.make("events", {
  id: Column.int().pipe(Column.primaryKey),
  active: Column.boolean(),
  payload: Column.json(Schema.Struct({ value: Schema.NumberFromString }))
})

declare const activeOnly: boolean
const matching = Query.select({ id: events.id, payload: events.payload }).pipe(
  Query.from(events),
  Query.when(activeOnly, Query.where(Query.eq(events.active, true))),
  Query.with("matching")
)
const find = Statement.make({ id: events.id }, ({ id }) =>
  Query.select({ id: matching.id, payload: matching.payload }).pipe(
    Query.from(matching),
    Query.where(Query.eq(matching.id, id))
  )
)
const compiled = Pg.Compiler.compile(find)
const rows = Pg.Executor.make().execute(compiled.bind({ id: 1 }))
const result = Query.resultSchema(find.plan)
declare const row: typeof result.Type
const value: number = row.payload.value
// @ts-expect-error conditional composition must retain the integer type
const invalid: string = row.id
void [rows, value, invalid]
