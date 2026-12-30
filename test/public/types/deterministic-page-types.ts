import * as Schema from "effect/Schema"
import { Checked, Column, Query as Q, Table, Type, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T

const rows = Table.make("rows", {
  id: Column.int().pipe(Column.primaryKey),
  handle: Column.text().pipe(Column.unique),
  score: Column.int().pipe(Column.nullable, Column.unique)
})
const read = Q.select(rows.columns).pipe(Q.from(rows))
export const check = Checked.requireDeterministicOrder(rows)
const byId = read.pipe(Q.orderBy(rows.id), check)
const byHandle = read.pipe(Q.orderBy(rows.handle), check)
Sq.Renderer.make().render(byId)
Pg.Renderer.make().render(byHandle)
export const ordered = read.pipe(Q.where(Q.gt(rows.id, 0)), Q.orderBy(rows.score, "desc"), Q.orderBy(rows.id), Q.limit(4), check)
type Values = Assert<Equal<Checked.CursorValues<typeof ordered>, readonly [number | null, number]>>
export const cursor = Checked.pageCursor(ordered, "postgres", [null, 1])
const checked: Checked.PageCursor<typeof ordered, "postgres"> = cursor
type Name = Assert<Equal<typeof cursor[0]["column"], "score">>
type Direction = Assert<Equal<typeof cursor[0]["direction"], "desc">>
type TieBreaker = Assert<Equal<typeof cursor[1]["column"], "id">>
type DefaultDirection = Assert<Equal<typeof cursor[1]["direction"], "asc">>
type First = Assert<Equal<typeof cursor[0]["nulls"], "first">>
type NonNull = Assert<Equal<typeof cursor[1]["nulls"], undefined>>
const sqlite = Checked.pageCursor(ordered, "sqlite", [7, 3])
const mysql = Checked.pageCursor(ordered, "mysql", [null, 3])
type Last = Assert<Equal<typeof sqlite[0]["nulls"] | typeof mysql[0]["nulls"], "last">>
// @ts-expect-error NULL placement is engine-specific
const wrongNulls: typeof sqlite = cursor
// @ts-expect-error a complete order is required
read.pipe(check)
// @ts-expect-error nullable UNIQUE admits ties
read.pipe(Q.orderBy(rows.score), check)
const duplicate = read.pipe(Q.orderBy(rows.id), Q.orderBy(rows.id, "desc"))
Pg.Renderer.make().render(duplicate)
// @ts-expect-error P258 is legal SQL but cannot define distinct cursor positions
duplicate.pipe(check)
// @ts-expect-error a literal cannot prove a key
read.pipe(Q.orderBy(1), check)
// @ts-expect-error the tie-breaker must be present
Checked.pageCursor(ordered, "postgres", [2])
// @ts-expect-error a non-null tie-breaker cannot be null
Checked.pageCursor(ordered, "postgres", [null, null])
// @ts-expect-error each component uses the column's decoded value
Checked.pageCursor(byHandle, "postgres", [123])
// @ts-expect-error the strict proof is opt-in
Checked.pageCursor(read.pipe(Q.orderBy(rows.id)), "postgres", [1])

const pairs = Table.make("pairs", { owner: Column.int(), label: Column.text() }).pipe(
  Table.primaryKey(t => [t.owner, t.label])
)
const mine = Table.alias(pairs, "mine")
const partial = Q.select(mine.columns).pipe(Q.from(mine), Q.orderBy(mine.owner))
const strict = Checked.requireDeterministicOrder(mine)
// @ts-expect-error a prefix does not cover a composite key
partial.pipe(strict)
const complete = partial.pipe(Q.orderBy(mine.label, "desc"), strict)
Checked.pageCursor(complete, "sqlite", [5, "a"])
// @ts-expect-error cursor positions follow ORDER BY, not an arbitrary value set
Checked.pageCursor(complete, "sqlite", ["a", 5])
// @ts-expect-error an unaliased table cannot witness the aliased order
partial.pipe(Q.orderBy(mine.label), Checked.requireDeterministicOrder(pairs))
// @ts-expect-error a join can repeat a key
read.pipe(Q.leftJoin(mine, Q.eq(rows.id, mine.owner)), Q.orderBy(rows.id), check)
// @ts-expect-error strict paging does not infer uniqueness through a GROUP BY
Q.select({ id: rows.id }).pipe(Q.from(rows), Q.groupBy(rows.id), Q.orderBy(rows.id), check)
const variable = Math.random() ? rows.id : rows.score
// @ts-expect-error an order that might omit the only non-null key is not a proof
read.pipe(Q.orderBy(variable), check)

// @ts-expect-error no direct table scan
Q.select({ id: rows.id }).pipe(Q.orderBy(rows.id), check)
const deferred = Table.make("deferred", { code: Column.int() })
const delayed = deferred.pipe(Unique.make((t: typeof deferred) => t.code).pipe(Pg.Unique.deferrable))
const delayedRead = Q.select(delayed.columns).pipe(Q.from(delayed), Q.orderBy(delayed.code))
// @ts-expect-error deferred uniqueness need not hold at the time of the query
delayedRead.pipe(Checked.requireDeterministicOrder(delayed))
const nullable = Table.make("nullable", { code: Column.int().pipe(Column.nullable) })
const singleNull = nullable.pipe(Unique.make((t: typeof nullable) => t.code).pipe(Pg.Unique.nullsNotDistinct))
const nullOrder = Q.select(singleNull.columns).pipe(
  Q.from(singleNull), Q.orderBy(singleNull.code), Checked.requireDeterministicOrder(singleNull)
)
Checked.pageCursor(nullOrder, "postgres", [null])

// @ts-expect-error this tie-breaker depends on a PostgreSQL-only constraint
Checked.pageCursor(nullOrder, "mysql", [null])
const custom = Table.make("custom", {
  code: Column.custom(Schema.NumberFromString, Type.text()).pipe(Column.primaryKey)
})
const byCode = Q.select(custom.columns).pipe(Q.from(custom), Q.orderBy(custom.code), Checked.requireDeterministicOrder(custom))
Checked.pageCursor(byCode, "sqlite", [23])
// @ts-expect-error cursor values carry decoded numbers, not their SQL encodings
Checked.pageCursor(byCode, "sqlite", ["23"])

// Long modifier chains must retain every position without exhausting TSRS.
const wide = Table.make("wide", {
  id: Column.int().pipe(Column.primaryKey),
  c0: Column.text(), c1: Column.text(), c2: Column.text(), c3: Column.text(), c4: Column.text(),
  c5: Column.text(), c6: Column.text(), c7: Column.text(), c8: Column.text(), c9: Column.text(),
  c10: Column.text(), c11: Column.text(), c12: Column.text(), c13: Column.text(), c14: Column.text(),
  c15: Column.text(), c16: Column.text(), c17: Column.text(), c18: Column.text(), c19: Column.text(),
  c20: Column.text(), c21: Column.text(), c22: Column.text(), c23: Column.text(), c24: Column.text(),
  c25: Column.text(), c26: Column.text(), c27: Column.text(), c28: Column.text(), c29: Column.text(),
  c30: Column.text()
})
const many = Q.select({ id: wide.id }).pipe(Q.from(wide))
  .pipe(Q.orderBy(wide.c0)).pipe(Q.orderBy(wide.c1)).pipe(Q.orderBy(wide.c2))
  .pipe(Q.orderBy(wide.c3)).pipe(Q.orderBy(wide.c4)).pipe(Q.orderBy(wide.c5))
  .pipe(Q.orderBy(wide.c6)).pipe(Q.orderBy(wide.c7)).pipe(Q.orderBy(wide.c8))
  .pipe(Q.orderBy(wide.c9)).pipe(Q.orderBy(wide.c10)).pipe(Q.orderBy(wide.c11))
  .pipe(Q.orderBy(wide.c12)).pipe(Q.orderBy(wide.c13)).pipe(Q.orderBy(wide.c14))
  .pipe(Q.orderBy(wide.c15)).pipe(Q.orderBy(wide.c16)).pipe(Q.orderBy(wide.c17))
  .pipe(Q.orderBy(wide.c18)).pipe(Q.orderBy(wide.c19)).pipe(Q.orderBy(wide.c20))
  .pipe(Q.orderBy(wide.c21)).pipe(Q.orderBy(wide.c22)).pipe(Q.orderBy(wide.c23))
  .pipe(Q.orderBy(wide.c24)).pipe(Q.orderBy(wide.c25)).pipe(Q.orderBy(wide.c26))
  .pipe(Q.orderBy(wide.c27)).pipe(Q.orderBy(wide.c28)).pipe(Q.orderBy(wide.c29))
  .pipe(Q.orderBy(wide.c30))
  .pipe(Q.orderBy(wide.id), Checked.requireDeterministicOrder(wide))
type LongCursor = Assert<Equal<Checked.CursorValues<typeof many>["length"], 32>>

const duplicateName = Table.make("rows", { id: Column.int() })
const unkeyed = Q.select(duplicateName.columns).pipe(Q.from(duplicateName), Q.orderBy(duplicateName.id))
// @ts-expect-error a different declaration with the same SQL name cannot prove uniqueness
unkeyed.pipe(check)
