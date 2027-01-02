import { Checked, Column, Executor, Query as Q, Statement, Table, Type, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"
import type * as Effect from "effect/Effect"

const t = Table.make("keys", { id: Column.int().pipe(Column.primaryKey), n: Column.int().pipe(Column.nullable) })
const child = Table.alias(t, "child")
const ids = Q.select({ id: t.id }).pipe(Q.from(t))
const one = Q.select({ n: Q.literal(1) })
const none = one.pipe(Q.where(false))
const noneByLimit = ids.pipe(Q.limit(0))
const first = ids.pipe(Q.limit(1))
const filtered = ids.pipe(Q.where(Q.eq(t.id, 1)), Q.where(Q.eq(t.id, 2)))
const count = Q.select({ count: Q.count(t.id) }).pipe(Q.from(t), Q.where(false))
const removed = Q.delete(t)
const results = Q.select({
  n: Q.scalar(one),
  empty: Q.scalar(none),
  contains: Q.inSubquery(t.id, ids),
  any: Q.compareAny(t.id, ids, "eq"),
  all: Q.compareAll(t.id, ids, "eq"),
  nullable: Q.inSubquery(t.id, Q.select({ n: t.n }).pipe(Q.from(t))),
  unmatched: Q.inSubquery(child.id, ids),
  emptySet: Q.inSubquery(child.id, noneByLimit)
}).pipe(Q.from(t), Q.leftJoin(child, Q.eq(t.id, child.id)))
declare const row: Q.ResultRow<typeof results>
const num: number = row.n
const empty: null = row.empty
const tests: readonly boolean[] = [row.contains, row.any, row.all, row.emptySet]
// @ts-expect-error A nullable inner result can yield unknown.
const nullable: boolean = row.nullable
// @ts-expect-error The left operand can be null after the outer join.
const unmatched: boolean = row.unmatched
const custom = Q.select({ a: Q.column("a", Type.int(), false), b: Q.column("b", Type.int(), true) })
declare const free: Q.ResultRow<typeof custom>
const a: number = free.a
// @ts-expect-error The supplied column contract allows NULL.
const b: number = free.b

declare const impossible: Q.ResultRows<typeof filtered>
declare const zero: Q.ResultRows<typeof noneByLimit>
declare const write: Q.ResultRows<typeof removed>
const noneReturned: readonly (readonly [])[] = [impossible, zero, write]
declare const exactly: Q.ResultRows<typeof count>
const countRows: readonly [Q.ResultRow<typeof count>] = exactly
// @ts-expect-error The explicit limit is one.
const tooMany: Q.ResultRows<typeof first> = [{ id: 1 }, { id: 2 }]
// @ts-expect-error DELETE has no RETURNING.
const bogus: Q.ResultRows<typeof removed> = [{}]

const byKey = ids.pipe(Q.where(Q.eq(t.id, 1)))
Checked.strictScalar(byKey)
Checked.strictScalar(first)
Checked.strictScalar(one)
Checked.strictScalar(count)
// @ts-expect-error The source can have many rows.
Checked.strictScalar(ids)
const db = Sqlite.Executor.make()
const bounded = db.execute(first).pipe(Executor.atMostOne)
const atomic = db.execute(one).pipe(Executor.exactlyOne)
const noResult = db.execute(removed).pipe(Executor.exactlyOne)
type AssertNever<T extends never> = T
type FewerErrors = AssertNever<Extract<Effect.Error<typeof bounded> | Effect.Error<typeof atomic>, { _tag: "ResultCardinalityError" }>>
type NoResult = AssertNever<Effect.Success<typeof noResult>>
// @ts-expect-error LIMIT cannot depend on the current row.
Pg.Renderer.make().render(ids.pipe(Q.limit(t.id)))
// @ts-expect-error PostgreSQL requires nonnegative limits.
Pg.Renderer.make().render(ids.pipe(Q.limit(-1)))
// @ts-expect-error OFFSET requires an integer.
ids.pipe(Q.offset(0.5))
// @ts-expect-error A singleton selection clause cannot silently replace its predecessor.
ids.pipe(Q.limit(1), Q.limit(2))
Sqlite.Renderer.make().render(ids.pipe(Q.limit(-1)))

type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T
declare const coin: boolean
const accounts = Table.make("accounts", {
  org: Column.int(), login: Column.text().pipe(Column.nullable), id: Column.int()
}).pipe(Unique.make(a => [a.org, a.login]))
const accountsById = Q.select({ id: accounts.id }).pipe(Q.from(accounts))
const org = Q.eq(accounts.org, 1)
const byLogin = accountsById.pipe(Q.where(Q.and(org, Q.eq("bob", accounts.login))))
type KeyBound = Assert<Equal<Q.RowCount<typeof byLogin>, 0 | 1>>
Checked.strictScalar(byLogin)
Checked.strictScalar(accountsById.pipe(Q.where(Q.eq(accounts.login, "bob")), Q.where(org)))
// @ts-expect-error A prefix alone need not be unique.
Checked.strictScalar(accountsById.pipe(Q.where(org)))
// @ts-expect-error IN can cover multiple values of one key column.
Checked.strictScalar(accountsById.pipe(Q.where(Q.and(org, Q.in(accounts.login, "bob", "sue")))))
// @ts-expect-error Alternative matches can select different rows.
Checked.strictScalar(ids.pipe(Q.where(Q.or(Q.eq(t.id, 2), Q.eq(t.id, 3)))))
// @ts-expect-error NULL can repeat in a nullable UNIQUE key.
Checked.strictScalar(accountsById.pipe(Q.where(Q.and(org, Q.isNotDistinctFrom(accounts.login, null)))))
// @ts-expect-error A conditional lookup cannot contribute both columns at once.
Checked.strictScalar(accountsById.pipe(Q.where(coin ? org : Q.eq(accounts.login, "bob"))))
// @ts-expect-error Joining a second source may multiply a key lookup.
Checked.strictScalar(byKey.pipe(Q.crossJoin(child)))
const manyBound = Q.select({ n: Pg.Function.call("generate_series", 1, 2) })
// @ts-expect-error A source-free opaque PostgreSQL call may produce a set.
Checked.strictScalar(manyBound)
Checked.strictScalar(manyBound.pipe(Q.limit(1)))

const mysqlFilter = Q.select({ id: Q.literal(1) }).pipe(Q.from(t), Q.having(Q.literal(true)))
// @ts-expect-error HAVING without an aggregate can keep multiple rows on MySQL.
Checked.strictScalar(mysqlFilter)
const maybeCount = count.pipe(Q.having(Q.gt(Q.count(t.id), 1)))
type AggregateFilter = Assert<Equal<Q.RowCount<typeof maybeCount>, 0 | 1>>
const emptyGroups = count.pipe(Q.groupBy(t.id))
type Grouped = Assert<Equal<Q.RowCount<typeof emptyGroups>, 0>>
const oneAfterNegative = one.pipe(Q.limit(-1), Q.offset(-1))
const maybeAfterOffset = one.pipe(Q.offset(coin ? 0 : 1))
const afterOffset = one.pipe(Q.offset(2))
type Negative = Assert<Equal<Q.RowCount<typeof oneAfterNegative>, 1>>
type Offset = Assert<Equal<Q.RowCount<typeof maybeAfterOffset>, 0 | 1>>
type Positive = Assert<Equal<Q.RowCount<typeof afterOffset>, 0>>
const combined = Q.unionAll(none, one)
const both = Q.unionAll(one, one)
const returned = Q.select({ combined: Checked.strictScalar(combined), absent: Q.scalar(afterOffset) })
declare const projected: Q.ResultRow<typeof returned>
const value: number = projected.combined
const missing: null = projected.absent
const singleton = Q.values([{ id: 1 }]).pipe(Q.as("singleton"))
const pair = Q.values([{ id: 1 }, { id: 2 }]).pipe(Q.as("pair"))
const singleRow = Q.select({ id: singleton.id }).pipe(Q.from(singleton))
const twoRows = Q.select({ id: pair.id }).pipe(Q.from(pair))
type Values = Assert<Equal<Q.RowCount<typeof singleRow>, 1>>
type Multiple = Assert<Equal<Q.RowCount<typeof twoRows>, "many">>
Checked.strictScalar(singleRow)
// @ts-expect-error Two guaranteed rows cannot be used as a scalar.
Checked.strictScalar(twoRows)
// @ts-expect-error Both arms are guaranteed non-empty.
const missingSecond: Q.ResultRows<typeof both> = [{ n: 1 }]
const absentWrite = db.execute(removed).pipe(Executor.atMostOne)
const present = db.execute(one).pipe(Executor.atMostOne)
const atMostError = db.execute(both).pipe(Executor.atMostOne)
const exactlyError = db.execute(both).pipe(Executor.exactlyOne)
const impossibleNonEmpty = db.execute(removed).pipe(Executor.nonEmpty)
const presentNonEmpty = db.execute(twoRows).pipe(Executor.nonEmpty)
type Some = Assert<Equal<Effect.Success<typeof present>["_tag"], "Some">>
type None = Assert<Equal<Effect.Success<typeof absentWrite>["_tag"], "None">>
type ImpossibleSingle = AssertNever<Effect.Success<typeof atMostError | typeof exactlyError | typeof impossibleNonEmpty>>
type NonEmptyValues = AssertNever<Extract<Effect.Error<typeof presentNonEmpty>, { _tag: "ResultCardinalityError" }>>
const deleted = Statement.make({ id: t.id }, ({ id }) => Q.delete(t).pipe(Q.where(Q.eq(t.id, id))))
const preparedDelete = db.prepare(deleted).execute({ id: 1 })
type Prepared = Assert<Equal<Effect.Success<typeof preparedDelete>, readonly []>>
const find = Statement.make({ id: t.id }, ({ id }) => ids.pipe(Q.where(Q.eq(t.id, id))))
const preparedFind = db.prepare(find).execute({ id: 1 })
type Lookup = Assert<Equal<Effect.Success<typeof preparedFind>["length"], 0 | 1>>

const insertNoReturn = Q.insert(t, { id: 1, n: null })
const updateNoReturn = Q.update(t, { n: null })
const create = Q.createTable(t)
const updatedNothing = updateNoReturn.pipe(Q.where(false), Q.returning({ id: t.id }))
const removedNothing = removed.pipe(Q.where(false), Q.returning({ id: t.id }))
type NoReturn = Assert<Equal<Q.RowCount<typeof create | typeof updateNoReturn | typeof insertNoReturn>, 0>>
type FalseWrite = Assert<Equal<Q.RowCount<typeof updatedNothing | typeof removedNothing>, 0>>
const metadata = db.executeResult(removed)
const preparedMeta = db.prepare(deleted).executeResult({ id: 1 })
type NoWriteRows = Assert<Equal<Effect.Success<typeof metadata | typeof preparedMeta>["rows"], readonly []>>
const zeroCount = count.pipe(Q.having(false))
type HavingFalse = Assert<Equal<Q.RowCount<typeof zeroCount>, 0>>
const reducedByDistinct = twoRows.pipe(Q.distinct())
const reducedByFilter = twoRows.pipe(Q.where(Q.gt(pair.id, 1)))
const groupedByKey = byKey.pipe(Q.groupBy(t.id))
type Reduced = Assert<Equal<Q.RowCount<typeof reducedByDistinct>, 1 | "many">>
type FilteredValues = Assert<Equal<Q.RowCount<typeof reducedByFilter>, 0 | 1 | "many">>
Checked.strictScalar(groupedByKey)
const aliasKey = Q.select({ id: child.id }).pipe(Q.from(child), Q.where(Q.eq(child.id, 1)))
Checked.strictScalar(aliasKey)
const userKey = Table.make("user_key", { id: Column.int() })
const deferredKey = userKey.pipe(Unique.make((k: typeof userKey) => k.id).pipe(Pg.Unique.deferrable))
const partialKey = userKey.pipe(Table.option({ kind: "index", columns: ["id"], unique: true, predicate: Q.literal(true) }))
// @ts-expect-error Deferred keys can temporarily allow duplicates.
Checked.strictScalar(Q.select({ id: deferredKey.id }).pipe(Q.from(deferredKey), Q.where(Q.eq(deferredKey.id, 1))))
// @ts-expect-error A partial index cannot establish whole-table uniqueness.
Checked.strictScalar(Q.select({ id: partialKey.id }).pipe(Q.from(partialKey), Q.where(Q.eq(partialKey.id, 1))))

// Choosing among literal inputs fixes a single value at execution time.
Checked.strictScalar(ids.pipe(Q.where(Q.eq(t.id, coin ? 1 : 2))))
const varying = Q.select({ n: coin ? Q.count(t.id) : Q.literal(1) }).pipe(Q.from(t))
// @ts-expect-error The non-aggregate branch emits one row per input.
Checked.strictScalar(varying)
const orderedAggregate = Q.select({ n: Q.literal(1) }).pipe(Q.from(t), Q.orderBy(Q.count(t.id)))
const nestedAggregate = Q.select({ n: Q.scalar(Q.select({ n: Q.count(t.id) })) }).pipe(Q.from(t))
type OuterAggregates = Assert<Equal<Q.RowCount<typeof orderedAggregate | typeof nestedAggregate>, 1>>
Checked.strictScalar(orderedAggregate)
Checked.strictScalar(nestedAggregate)
type OtherFailures = Assert<Equal<Effect.Error<typeof bounded>, Effect.Error<ReturnType<typeof db.execute<typeof first>>>>>

declare const limit: number
const dynamicPage = twoRows.pipe(Q.limit(limit))
type DynamicPage = Assert<Equal<Q.RowCount<typeof dynamicPage>, 0 | 1 | "many">>
