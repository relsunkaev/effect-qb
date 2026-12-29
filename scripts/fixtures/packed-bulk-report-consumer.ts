import type * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import type * as SqlClient from "effect/sql/SqlClient"
import { Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import { descending, ingest, merge, readings, report } from "./dist/bulk-report.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T
type Reading = { readonly id: number; readonly payload: { readonly value: number } }
const write = merge([{ id: 1, payload: { value: 10 } }])
type Write = Expect<Equal<Effect.Success<typeof write>, readonly Reading[]>>
const stream = ingest(Stream.make({ id: 1, payload: { value: 10 } }))
type Context = Expect<Equal<Effect.Services<typeof stream>, SqlClient.SqlClient>>
// @ts-expect-error the input is decoded even though PostgreSQL stores a string
ingest(Stream.make({ id: 1, payload: { value: "10" } }))
// @ts-expect-error the emitted declaration must retain the primary key requirement
merge([{ payload: { value: 10 } }])
type Report = Expect<Equal<Query.ResultRow<typeof report>, {
  readonly ids: readonly number[] | null
  readonly stored: readonly { readonly value: string }[] | null
  readonly median: number | null
}>>
Pg.Renderer.make().render(report)
// @ts-expect-error PostgreSQL collection functions stay dialect-specific
My.Renderer.make().render(report)
const reused = Pg.Function.arrayAgg(readings.id).pipe(descending)
// @ts-expect-error an aggregate order expression carries its source across package boundaries
Pg.Renderer.make().render(Query.select({ ids: reused }))
