import * as Schema from "effect/Schema"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

export const entries = Table.make("entries", {
  id: Column.int().pipe(Column.brand, Column.primaryKey),
  payload: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString }))
})

export const find = Statement.make({ id: entries.id, fallback: entries.payload }, ({ fallback, id }) =>
  Query.select({ id: entries.id, payload: entries.payload, fallback, storedCount: fallback.count }).pipe(
    Query.from(entries),
    Query.where(Query.eq(entries.id, id))
  ))

export const compiled = Pg.Compiler.compile(find)
export const all = Pg.Compiler.compile(Query.select({ payload: entries.payload }).pipe(Query.from(entries)))
export const logicalPlan = find.plan
export const staticPlan = all.plan
export const reader = Pg.Executor.make().pipe(Pg.Executor.readOnly)
export const prepared = reader.prepare(compiled)
export const bind = (input: Statement.InputOf<typeof find>) => compiled.bind(input)
