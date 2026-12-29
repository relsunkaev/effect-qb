import { Cast, Query, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const large = Query.literal(16777217)
const input = Query.select({ id: Query.literal(1), value: Query.literal(0.1) }).pipe(Query.with("numbers"))
const spec = { orderBy: [{ value: input.id }] } as const
const direct = Pg.Function.arrayAgg(large)
const projected = Pg.Function.arrayAgg(input.value)
const real = Pg.Function.arrayAgg(Cast.to(large, Type.real()))
const previous = Query.lag(direct, { spec, default: [16777217] })
const next = Query.lead(projected, { spec, default: [0.1] })
const query = Query.select({
  previous, next, storedPrevious: Pg.Jsonb.toJsonb(previous), storedNext: Pg.Jsonb.toJsonb(next),
  explicit: Query.lead(real, { spec, default: [16777216] })
}).pipe(Query.from(input), Query.groupBy(input.id))
type Defaults = Expect<Equal<Query.ResultRow<typeof query>, {
  readonly previous: readonly 16777217[] | null
  readonly next: readonly 0.1[] | null
  readonly storedPrevious: readonly 16777217[] | null
  readonly storedNext: readonly 0.1[] | null
  readonly explicit: readonly number[] | null
}>>
// @ts-expect-error a float4-rounded default does not match the exact literal
Query.lag(direct, { spec, default: [16777216] })
// @ts-expect-error projected literal defaults retain the same precision requirement
Query.lead(projected, { spec, default: [0.10000000149011612] })

const rows = Query.values([{ id: 1, v: 7 }, { id: 1, v: 8 }, { id: 2, v: 9 }]).pipe(Query.as("rows"))
const byId = { orderBy: [{ value: rows.id }] } as const
const outside = Query.select({
  scalar: Query.lag(Query.max(rows.v), { spec: byId, default: 3 }),
  elements: Query.lead(Pg.Function.arrayAgg(rows.v), { spec: byId, default: [10] })
}).pipe(Query.from(rows), Query.groupBy(rows.id))
type Outside = Expect<Equal<Query.ResultRow<typeof outside>, {
  readonly scalar: number | null
  readonly elements: readonly number[] | null
}>>
// @ts-expect-error a numeric input cannot take a text default
Query.lead(Query.max(rows.v), { spec: byId, default: "outside" })
// @ts-expect-error a numeric collection cannot take a text element
Query.lag(Pg.Function.arrayAgg(rows.v), { spec: byId, default: ["outside"] })
const explicit = Query.values([{ v: Query.literal(7) }]).pipe(Query.as("exact"))
// @ts-expect-error an explicit literal keeps its narrower default type
Query.lag(explicit.v, { spec: byId, default: 8 })
