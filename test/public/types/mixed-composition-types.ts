import { Column, Query as Q, Table } from "effect-qb"
import * as Schema from "effect/Schema"

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T

const users = Table.make("users", { id: Column.int() })
const orders = Table.make("orders", {
  id: Column.int(), owner: Column.int(), label: Column.text().pipe(Column.nullable)
})
const details = Table.make("details", {
  order: Column.int(), data: Column.json(Schema.Struct({ count: Schema.NumberFromString }))
})
const withOrders = Q.leftJoin(orders, Q.eq(users.id, orders.owner))
const selected = Q.select({
  id: users.id, label: orders.label, count: details.data.count, data: details.data
}).pipe(
  Q.from(users),
  withOrders,
  Q.leftJoin(details, Q.eq(orders.id, details.order)),
  Q.where(Q.isNotNull(orders.label))
)
type Row = Q.ResultRow<typeof selected>
type Result = Assert<Same<Row, {
  readonly id: number
  readonly label: string
  readonly count: string | null
  readonly data: { readonly count: number } | null
}>>

declare const choose: boolean
const other = Table.make("orders", { id: Column.real() })
const alternative = choose ? Q.isNull(orders.label) : Q.eq(other.id, users.id)
// @ts-expect-error the binary branch uses a different definition of orders.id
selected.pipe(Q.where(alternative))
// @ts-expect-error a nested unary operand must also match the bound table
selected.pipe(Q.where(Q.not(Q.isNull(other.id))))
