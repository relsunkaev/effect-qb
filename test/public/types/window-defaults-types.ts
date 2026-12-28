import * as Schema from "effect/Schema"
import { Column, Function as F, Query as Q, Table } from "effect-qb"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const items = Table.make("items", {
  id: Column.int(),
  value: Column.text().pipe(Column.schema(Schema.NumberFromString)),
  payload: Column.json(Schema.Struct({ score: Schema.NumberFromString }))
})
const spec = { orderBy: [{ value: items.id }] } as const
const plan = Q.select({
  prev: F.lag(items.value, { spec, default: 99 }),
  next: Q.lead(items.payload, { spec, default: { score: 2 } })
}).pipe(Q.from(items))

type DecodedResults = Expect<Equal<Q.ResultRow<typeof plan>, {
  readonly prev: number | null
  readonly next: { readonly score: number } | null
}>>
// @ts-expect-error lag accepts the decoded column value
Q.lag(items.value, { spec, default: "99" })
// @ts-expect-error lead accepts decoded JSON fields
F.lead(items.payload, { spec, default: { score: "2" } })
