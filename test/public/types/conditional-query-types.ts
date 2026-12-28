import { Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T

const users = Table.make("users", { id: Column.int(), name: Column.text().pipe(Column.nullable) })
const posts = Table.make("posts", { id: Column.int(), title: Column.text() })
const renderer = Pg.Renderer.make()
declare const condition: boolean

const totals = Q.select({ id: users.id, total: Q.count(users.id) })
renderer.render(totals.pipe(Q.from(users), Q.when(true, Q.groupBy(users.id))))
const maybeGrouped = totals.pipe(Q.from(users), Q.when(condition, Q.groupBy(users.id)))
// @ts-expect-error the false branch leaves an ungrouped column in an aggregate selection
renderer.render(maybeGrouped)
// @ts-expect-error a subsequent modifier must retain the missing group
renderer.render(maybeGrouped.pipe(Q.orderBy(users.id)))
const partialGroup = Q.select({ name: users.name }).pipe(Q.from(users), Q.when(condition, Q.groupBy(users.id)))
// @ts-expect-error the true branch leaves name ungrouped
renderer.render(partialGroup)
const ids = Q.select({ id: users.id }).pipe(Q.from(users))
const byId = ids.pipe(Q.groupBy(users.id))
const disjoint = condition ? byId : ids.pipe(Q.groupBy(users.name))
// @ts-expect-error one branch groups by the wrong key
renderer.render(disjoint)
// @ts-expect-error a query with no shared grouping key still has a GROUP BY
renderer.render(disjoint.pipe(Q.orderBy(users.id)))
const byName = Q.select({ name: users.name }).pipe(Q.from(users), Q.groupBy(users.name))
renderer.render(condition ? byId : byName)

const source = Q.select({ id: posts.id }).pipe(Q.from(posts))
const maybeInsert = Q.insert(users).pipe(Q.when(condition, Q.from(source)))
// @ts-expect-error the false branch omits the required id
renderer.render(maybeInsert)
// @ts-expect-error RETURNING does not supply an insert source
renderer.render(maybeInsert.pipe(Q.returning({ id: users.id })))

const joined = Q.select({
  matched: Q.case().when(Q.eq(users.id, 1), posts.id).else(users.id),
  fallback: Q.case().when(Q.eq(posts.id, 1), 123).else(posts.id),
  label: Q.case().when(Q.eq(users.id, 1), "one").when(Q.eq(users.id, 2), "two").else("other")
}).pipe(Q.from(users), Q.leftJoin(posts, Q.eq(posts.id, users.id)))
type Joined = Q.ResultRow<typeof joined>
type Matched = Assert<Equal<Joined["matched"], number | null>>
// SQL UNKNOWN reaches the ELSE branch and can still read a missing post.
type Fallback = Assert<Equal<Joined["fallback"], number | null>>
type Label = Assert<Equal<Joined["label"], "one" | "two" | "other">>

const coalesced = Q.select({ title: Q.coalesce(condition ? posts.title : null, null) }).pipe(Q.from(posts))
type Title = Assert<Equal<Q.ResultRow<typeof coalesced>["title"], string | null>>
declare const nulls: readonly null[]
const filters = Q.select({
  and: Q.andAll([null, true]),
  or: Q.orAll([null, false]),
  dynamic: Q.andAll(nulls)
})
type Filters = Q.ResultRow<typeof filters>
type And = Assert<Equal<Filters["and"], boolean | null>>
type Or = Assert<Equal<Filters["or"], boolean | null>>
// A dynamic list may be empty, in which case AND returns true.
type Dynamic = Assert<Equal<Filters["dynamic"], boolean | null>>

const series = Pg.Query.generateSeries(users.id, 10)
// @ts-expect-error a table function cannot reference a source outside its scope
Q.select({ value: series.value }).pipe(Q.from(series))
renderer.render(Q.select({ id: users.id, value: series.value }).pipe(Q.from(users), Q.crossJoin(series)))

// @ts-expect-error a standalone VALUES row has no outer table
Q.values([{ id: 1 }, { id: users.id }])
// @ts-expect-error a standalone UNNEST column has no outer table
Q.unnest({ id: [users.id] }, "unbound")
const wrongType = Q.values([{ id: "text" }])
// @ts-expect-error VALUES must match the insert column type
Q.insert(users).pipe(Q.from(wrongType))
// @ts-expect-error aliasing a VALUES source cannot bypass target validation
Q.insert(users).pipe(Q.from(wrongType.pipe(Q.as("data"))))
// @ts-expect-error aliased UNNEST source omits the required id
Q.insert(users).pipe(Q.from(Q.unnest({ name: ["Ada"] }, "data")))
const rows = Q.values([{ id: 1 }, { id: 2 }])
renderer.render(Q.insert(users).pipe(Q.from(rows)))
renderer.render(Q.insert(users).pipe(Q.from(rows.pipe(Q.as("data")))))
renderer.render(Q.insert(users).pipe(Q.from(Q.unnest({ id: [1, 2] }, "data"))))

const seriesRows = Pg.Query.generateSeries(1, 2)
const all = Q.select({ value: seriesRows.value }).pipe(Q.from(seriesRows))
const first = all.pipe(Q.orderBy(seriesRows.value), Q.limit(1))
const last = all.pipe(Q.orderBy(seriesRows.value, "desc"), Q.limit(1))
const result = Q.intersect(Q.union(first, last), last)
renderer.render(result)
// @ts-expect-error a portable set operator preserves the PostgreSQL-only source
Sq.Renderer.make().render(result)

const constant = Q.select({ id: Q.literal(1) })
const postgresOnly = constant.pipe(Q.from(seriesRows))
const sqliteOnly = constant.pipe(Q.where(Q.eq(Sq.Function.lower("A"), "a")))
renderer.render(Q.union(constant, postgresOnly))
// @ts-expect-error identical projections cannot combine incompatible engine requirements
Q.union(postgresOnly, sqliteOnly)
