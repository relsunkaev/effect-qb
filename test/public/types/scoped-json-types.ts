import { Column, Query as Q, Table } from "effect-qb"
import * as Schema from "effect/Schema"
const identity = Symbol()
const other = Symbol()
const table = Table.make("t", {
  id: Column.int(),
  data: Column.json(Schema.Struct({
    count: Schema.Number,
    items: Schema.Array(Schema.Struct({ code: Schema.String }))
  }))
})
const alias = Table.alias(table,"a")
const owner = Q.scoped(alias, identity)
const foreign = Q.scoped(alias, other)
Q.select({data:owner.data}).pipe(Q.from(owner))
const nested = Q.select({count:owner.data.count, code:owner.data.items[0]!.code}).pipe(Q.from(owner))
declare const row: Q.ResultRow<typeof nested>
const count: number = row.count
const code: string | null = row.code
// @ts-expect-error A JSON property must preserve its root's owner.
Q.select({count:owner.data.count}).pipe(Q.from(alias))
// @ts-expect-error A nested JSON property must preserve its root's owner.
Q.select({code:owner.data.items[0]!.code}).pipe(Q.from(alias))
// @ts-expect-error Distinct owners cannot borrow each other's JSON paths.
Q.select({count:owner.data.count}).pipe(Q.from(foreign))
