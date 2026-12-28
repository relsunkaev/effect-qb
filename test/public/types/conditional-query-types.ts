import { Column, Query as Q, Statement, Table } from "effect-qb"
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

const defaults = Table.make("defaults", { note: Column.text().pipe(Column.nullable) })
const emails = Table.make("emails", { email: Column.text() })
const returningOne = Q.returning({ id: Q.literal(1) })
const complete = condition ? Q.insert(defaults) : Q.insert(users, { id: 1 })
renderer.render(complete)
renderer.render(returningOne(complete))
Pg.Executor.make().prepare(Statement.make({}, () => complete))
const pending = Q.insert(users)
const mixed = condition ? ids : pending
// @ts-expect-error SELECT cannot make the pending INSERT executable
renderer.render(mixed)
// @ts-expect-error prepare must check the pending branch too
Pg.Executor.make().prepare(mixed)
// @ts-expect-error named statements must be complete before their plan state is erased
Statement.make({}, () => mixed)
// @ts-expect-error neither target can omit values, even though their keys are disjoint
renderer.render(condition ? pending : Q.insert(emails))
// @ts-expect-error the users target still needs id
renderer.render(Q.insert(condition ? users : defaults))
// @ts-expect-error RETURNING must preserve the pending branch across statement kinds
renderer.render(returningOne(condition ? pending : Q.delete(users)))
// @ts-expect-error a modifying CTE with a possible pending insert is incomplete
Q.with("changes")(condition ? returningOne(pending) : ids)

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

const textIds = Table.make("text_ids", { id: Column.text() })
const copies = Table.make("copies", { id: Column.int() })
const textSource = Q.select({ id: textIds.id }).pipe(Q.from(textIds))
const wider = Q.select({ id: users.id, extra: users.name }).pipe(Q.from(users))
const maybeWider = condition ? ids : wider
const maybeExtra = condition ? Q.values([{ id: 1 }]) : Q.values([{ id: 1, extra: "x" }])
// Retain the extra key even though both branches have the exact same id expression.
// @ts-expect-error one SELECT has a column outside the target
pending.pipe(Q.from(maybeWider))
// @ts-expect-error conditionally applying FROM cannot hide an extra column
pending.pipe(Q.when(condition, Q.from(maybeWider)))
// @ts-expect-error the wider VALUES row is not a subset of the target
pending.pipe(Q.from(maybeExtra))
// @ts-expect-error the same constraint applies after aliasing
pending.pipe(Q.from(maybeExtra.pipe(Q.as("data"))))
// @ts-expect-error one array source inserts an extra column
pending.pipe(Q.from(condition ? Q.unnest({ id: [1] }, "data") : Q.unnest({ id: [1], extra: ["x"] }, "data")))
// @ts-expect-error scalar subqueries must project one column in every branch
Q.scalar(maybeWider)
// @ts-expect-error membership subqueries also require exactly one column
Q.inSubquery(1, maybeWider)
// @ts-expect-error quantified operands must have exactly one column
Q.compareAny(1, maybeWider, "eq")
Q.scalar(Q.select({ 0: users.id }).pipe(Q.from(users)))
const mixedKeys = Q.select({ 0: users.id, other: users.id }).pipe(Q.from(users))
// @ts-expect-error numeric keys also project SQL columns
Q.scalar(mixedKeys)
// @ts-expect-error membership also checks columns declared with numeric keys
Q.inSubquery(1, mixedKeys)
const maybeEmpty = Q.select({ ...Q.includeIf(condition, { id: users.id }) }).pipe(Q.from(users))
// @ts-expect-error the sole column can be omitted
Q.scalar(maybeEmpty)
// @ts-expect-error a quantified operand cannot have an empty projection
Q.compareAll(1, maybeEmpty, "eq")
renderer.render(Q.select({ value: Q.scalar(condition ? ids : Q.select({ differentKey: Q.literal(1) })) }))
renderer.render(Q.select({ value: Q.scalar(condition ? ids : source), found: Q.exists(maybeWider) }))
renderer.render(pending.pipe(Q.from(condition ? ids : source)))
renderer.render(pending.pipe(Q.from(condition ? rows : source)))
renderer.render(Q.insert(condition ? users : copies).pipe(Q.from(source)))
// @ts-expect-error a conditional SELECT can produce the wrong type
pending.pipe(Q.from(condition ? source : textSource))
// @ts-expect-error the other SELECT still has an unbound source
pending.pipe(Q.from(condition ? source : Q.select({ id: users.id })))
// @ts-expect-error a SELECT cannot mask an extra column in VALUES
pending.pipe(Q.from(condition ? source : Q.values([{ id: 1, extra: "x" }])))
// @ts-expect-error all VALUES branches must be compatible with the target
pending.pipe(Q.from(condition ? rows : wrongType))
// @ts-expect-error aliases cannot hide an invalid VALUES branch
pending.pipe(Q.from(condition ? rows.pipe(Q.as("data")) : wrongType.pipe(Q.as("data"))))
// @ts-expect-error the second UNNEST source is missing id
pending.pipe(Q.from(condition ? Q.unnest({ id: [1] }, "data") : Q.unnest({ name: ["A"] }, "data")))
// @ts-expect-error a table is not an INSERT source without a projection
pending.pipe(Q.from(condition ? users : source))
// @ts-expect-error a bare SELECT plan is not a table source
Q.select({ id: users.id }).pipe(Q.from(condition ? users : source))
// @ts-expect-error the source is incompatible with one possible target
Q.insert(condition ? users : textIds).pipe(Q.from(source))
const eitherTarget = condition ? pending : Q.insert(textIds)
// @ts-expect-error the same check applies when choosing between pending inserts
eitherTarget.pipe(Q.from(source))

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
