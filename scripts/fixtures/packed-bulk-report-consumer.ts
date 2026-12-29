import type * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import type * as SqlClient from "effect/sql/SqlClient"
import { type BigIntString, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import { base, byAmount, deferred, descending, distinctOne, grouped, indexed, ingest, insertStream, merge, primary, readings, report, summary, update } from "./dist/bulk-report.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T
type Reading = { readonly id: number; readonly payload: { readonly value: number } }
const write = merge([{ id: 1, payload: { value: 10 } }])
type Write = Expect<Equal<Effect.Success<typeof write>, readonly Reading[]>>
const stream = ingest(Stream.make({ id: 1, payload: { value: 10 } }))
type Context = Expect<Equal<Effect.Services<typeof stream>, SqlClient.SqlClient>>
const batch = Stream.make({ id: 1, payload: { value: 10 } })
batch.pipe(insertStream)
const unknownColumn = Stream.make({ id: 2, payload: { value: 20 }, extra: true })
// @ts-expect-error the exported stream writer still checks each union member's columns
batch.pipe(Stream.concat(unknownColumn), insertStream)
// @ts-expect-error the public namespace must reject unknown columns on direct calls
Pg.Bulk.insertStream(readings)(unknownColumn)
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
Pg.Renderer.make().render(summary)
Pg.Renderer.make().render(grouped)
Pg.Renderer.make().render(Query.select({ distinctOne }))
const accept = (r: Query.ResultRow<typeof grouped>): { readonly n: string; readonly first: number | null } => r
type Summary = Query.ResultRow<typeof summary>
type Total = Expect<Equal<Summary["total"], BigIntString | null>>
type GroupIds = Expect<Equal<Summary["group"]["ids"], readonly number[] | null>>
type ArrayIds = Expect<Equal<Summary["groups"][0], readonly number[] | null>>
Pg.Bulk.upsert(readings, [{ id: 1, payload: { value: 10 } }], { target: "id", update })
const entries = [{ code: "a", amount: 1 }]
Pg.Bulk.upsert(base.pipe(primary), entries, { target: "code" })
Pg.Bulk.upsert(base.pipe(byAmount, deferred), entries, { target: "amount" })
// @ts-expect-error reusing an exported selector must preserve deferrability
Pg.Bulk.upsert(base.pipe(byAmount, deferred), entries, { target: "code" })
Pg.Bulk.upsert(indexed, entries, { target: "amount" })
// @ts-expect-error the replacement key is the only unique index
Pg.Bulk.upsert(indexed, entries, { target: "code" })
// @ts-expect-error a table with a PostgreSQL index must retain its fields
Pg.Bulk.upsert(indexed, entries, { target: "missing" })
// @ts-expect-error PostgreSQL collection functions stay dialect-specific
My.Renderer.make().render(report)
const reused = Pg.Function.arrayAgg(readings.id).pipe(descending)
// @ts-expect-error an aggregate order expression carries its source across package boundaries
Pg.Renderer.make().render(Query.select({ ids: reused }))
