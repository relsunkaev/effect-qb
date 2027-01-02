import * as Schema from "effect/Schema"
import { Column, Function as F, Json, Query as Q, Scalar, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { windowScenarios } from "../conformance/window.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const entries = Table.make("entries", {
  id: Column.int(),
  score: Column.int().pipe(Column.nullable),
  label: Column.text(),
  date: Column.date(),
  payload: Column.json(Schema.Struct({ score: Schema.NumberFromString }))
})
const other = Table.alias(entries, "other")
const spec = { orderBy: [{ value: entries.id }] } as const
const fallback = F.lag(entries.id, { spec, default: 0 })
const current = Q.lead(entries.id, { spec, offset: 0 })
type FallbackMode = Expect<Equal<Scalar.NullabilityOf<typeof fallback>, "never">>
type CurrentMode = Expect<Equal<Scalar.NullabilityOf<typeof current>, "never">>

declare const offset: number
declare const optional: Q.OffsetOptions<typeof entries.id, typeof spec>
Q.lag<typeof entries.id, typeof spec>(entries.id, optional)
declare const maybeZero: { spec: typeof spec; offset?: 0 }
const rows = Q.select({
  fallback,
  current,
  dynamic: Q.lag(entries.id, { spec, offset }),
  dynamicDefault: Q.lead(entries.id, { spec, offset, default: 2 }),
  optional: Q.lag(entries.id, optional),
  maybeZero: Q.lead(entries.id, maybeZero),
  nullable: F.lead(entries.score, { spec, default: 0 }),
  optionalJoin: F.lead(other.id, { spec, default: 0 }),
  optionalCurrent: Q.lag(other.id, { spec, offset: 0 }),
  document: Json.toJson(Q.lag(entries.payload, { spec, default: { score: 3 } })),
  nested: Json.buildObject({ value: Q.lead(entries.payload, { spec, default: { score: 2 } }) })
}).pipe(Q.from(entries), Q.leftJoin(other, Q.eq(entries.id, other.id)))
type Results = Expect<Equal<Q.ResultRow<typeof rows>, {
  readonly fallback: number
  readonly current: number
  readonly dynamic: number | null
  readonly dynamicDefault: number
  readonly optional: number | null
  readonly maybeZero: number | null
  readonly nullable: number | null
  readonly optionalJoin: number | null
  readonly optionalCurrent: number | null
  readonly document: { readonly score: number }
  readonly nested: { readonly value: { readonly score: string } }
}>>

const present = Q.isNotNull(entries.score)
const selected = Q.select({
  previous: F.lag(entries.score, { spec, default: 1 }),
  blank: Q.lead(entries.score, { spec, default: null }),
  zero: Q.lead(entries.score, { spec, default: null, offset: 0 }),
  earlier: Q.lag(entries.score, { spec })
}).pipe(Q.from(entries), Q.where(present))
type Guarded = Expect<Equal<Q.ResultRow<typeof selected>, {
  readonly previous: number
  readonly blank: number | null
  readonly zero: number
  readonly earlier: number | null
}>>
const guarded = Q.select({
  same: Q.case().when(present, Q.lead(entries.score, { spec, offset: 0 })).else(2),
  adjacent: Q.case().when(present, Q.lag(entries.score, { spec, default: 1 })).else(2)
}).pipe(Q.from(entries))
type Conditional = Expect<Equal<Q.ResultRow<typeof guarded>, {
  readonly same: number
  readonly adjacent: number | null
}>>

const byId = Q.select({
  earlier: Q.lag(entries.id, { spec, offset: 0, default: 2 }),
  later: Q.lead(entries.id, { spec, offset: 0 })
}).pipe(Q.from(entries), Q.where(Q.eq(entries.id, 1)))
type Exact = Expect<Equal<Q.ResultRow<typeof byId>, { readonly earlier: 1; readonly later: 1 }>>

// @ts-expect-error an unknown option must not silently select the default offset
Q.lag(entries.id, { spec, offest: 1 })
// @ts-expect-error negative portable offsets are rejected before rendering
Q.lag(entries.id, { spec, offset: -1 })
// @ts-expect-error a default must not bypass the offset check
F.lead(entries.id, { spec, offset: 0.5, default: 0 })
// @ts-expect-error offsets must be safe integers
F.lag(entries.id, { spec, offset: 9007199254740992, default: 1 })
declare const choices: 1 | -1
// @ts-expect-error every candidate offset must be legal
Q.lead(entries.id, { spec, offset: choices })

const count = Q.count(entries.id)
// @ts-expect-error a frame cannot begin with UNBOUNDED FOLLOWING
Pg.Function.over(count, { frame: { unit: "rows", start: "unboundedFollowing" } })
// @ts-expect-error a frame cannot end with UNBOUNDED PRECEDING
My.Function.over(count, { frame: { unit: "rows", start: "currentRow", end: "unboundedPreceding" } })
// @ts-expect-error a boundary has one direction
Sq.Function.over(count, { frame: { unit: "rows", start: { following: 0, preceding: 1 } } })
// @ts-expect-error the offset must be non-negative
Pg.Function.firstValue(entries.score, { ...spec, frame: { unit: "rows", start: { preceding: -2 } } })
// @ts-expect-error the end is checked, too
My.Function.lastValue(entries.id, { ...spec, frame: { unit: "rows", start: "currentRow", end: { following: 1.5 } } })
// @ts-expect-error CURRENT ROW precedes no PRECEDING boundary
Pg.Function.over(count, { frame: { unit: "rows", start: "currentRow", end: { preceding: 1 } } })
// @ts-expect-error the implicit end is CURRENT ROW
Sq.Function.over(count, { frame: { unit: "rows", start: { following: 0 } } })
// @ts-expect-error the end cannot be in an earlier category
My.Function.firstValue(entries.id, { ...spec, frame: { unit: "rows", start: { following: 1 }, end: "currentRow" } })

declare const start: "currentRow" | "unboundedPreceding"
// @ts-expect-error one possible starting category is too late
Pg.Function.over(count, { frame: { unit: "rows", start, end: { preceding: 1 } } })
declare const unit: "range" | "rows"
// @ts-expect-error RANGE is a possible mode and there is no ordering key
Pg.Function.over(count, { frame: { unit, start: { preceding: 2 } } })

// Same-category bounds can describe an empty frame.
Pg.Function.over(count, { frame: { unit: "rows", start: { preceding: 1 }, end: { preceding: 2 } } })
My.Function.over(count, { ...spec, frame: { unit: "rows", start: { following: 3 }, end: { following: 1 } } })
Sq.Function.lastValue(entries.id, { ...spec, frame: { unit: "rows", start: { preceding: offset } } })

const range = { unit: "range", start: { preceding: 1 } } as const
// @ts-expect-error offset RANGE needs exactly one ordering key
Pg.Function.over(count, { frame: range })
// @ts-expect-error the ORDER BY tuple cannot contain two terms
My.Function.over(count, { orderBy: [{ value: entries.id }, { value: entries.score }], frame: range })
// @ts-expect-error end offsets have the same requirement
Sq.Function.over(count, { frame: { unit: "range", start: "currentRow", end: { following: 1 } } })
// @ts-expect-error numeric offsets do not represent temporal intervals
Pg.Function.over(count, { orderBy: [{ value: entries.date }], frame: range })
// @ts-expect-error a text key does not accept numeric offsets in MySQL
My.Function.firstValue(entries.id, { orderBy: [{ value: entries.label }], frame: range })
// @ts-expect-error PostgreSQL requires ordering for GROUPS
Pg.Function.over(count, { frame: { unit: "groups", start: "currentRow" } })
Pg.Function.over(count, { ...spec, frame: range })
My.Function.lastValue(entries.id, { ...spec, frame: range })
Pg.Function.over(count, { frame: { unit: "range", start: "currentRow" } })
Sq.Function.over(count, { frame: { unit: "groups", start: "currentRow" } })
Sq.Function.over(count, { orderBy: [{ value: entries.label }], frame: range })

Pg.Renderer.make().render(windowScenarios.windowGroups.plan)
Sq.Renderer.make().render(windowScenarios.windowGroups.plan)
Sq.Renderer.make().render(windowScenarios.sqliteWindowFrame.plan)
// @ts-expect-error standard aggregate inputs cannot hide the GROUPS requirement
My.Renderer.make().render(windowScenarios.windowGroups.plan)
// @ts-expect-error the SQLite no-order exception does not apply on PostgreSQL
Pg.Renderer.make().render(windowScenarios.sqliteWindowFrame.plan)
const byText = Q.select({
  n: Sq.Function.over(count, { orderBy: [{ value: entries.label }], frame: range })
}).pipe(Q.from(entries), Q.with("byText"))
const nested = Q.select({ n: byText.n }).pipe(Q.from(byText))
Sq.Renderer.make().render(nested)
// @ts-expect-error a CTE retains SQLite's non-numeric RANGE semantics
Pg.Renderer.make().render(nested)
// @ts-expect-error MySQL also requires a numeric key for a numeric offset
My.Renderer.make().render(nested)
