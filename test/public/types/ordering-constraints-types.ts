import { Aggregate, Checked, Column as C, PrimaryKey, Query as Q, Statement, Table as T, Type, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const a = T.make("records", { id: C.int().pipe(C.primaryKey), x: C.int(), v: C.text() })
const pg = Pg.Renderer.make()
const my = My.Renderer.make()
const sq = Sq.Renderer.make()
const q = Q.select({ id: a.id }).pipe(Q.from(a))
const on = Pg.Query.distinctOn(a.id, a.x)
pg.render(q.pipe(on))
pg.render(q.pipe(on, Q.orderBy(a.x)))
pg.render(q.pipe(Q.orderBy(a.x), Q.orderBy(a.id), on, Q.orderBy(a.v)))
pg.render(q.pipe(on, Q.orderBy(a.x), Q.orderBy(a.x), Q.orderBy(a.id)))
// @ts-expect-error The ordering initially skips one of the distinct keys.
pg.render(q.pipe(on, Q.orderBy(a.id), Q.orderBy(a.v)))
// @ts-expect-error The ordering is also checked when specified first.
pg.render(q.pipe(Q.orderBy(a.x), Pg.Query.distinctOn(a.id)))
// @ts-expect-error PostgreSQL requires plain DISTINCT sort expressions to be projected.
pg.render(q.pipe(Q.distinct(), Q.orderBy(a.x)))
// @ts-expect-error Apply the same check to earlier ordering.
pg.render(q.pipe(Q.orderBy(a.x), Q.distinct()))
sq.render(q.pipe(Q.distinct(), Q.orderBy(a.x)))
pg.render(q.pipe(Q.distinct(), Q.orderBy(a.id)))
// @ts-expect-error Two DISTINCT modes cannot coexist.
q.pipe(Q.distinct(), on)
// @ts-expect-error The reverse order also conflicts.
q.pipe(on, Q.distinct())
// @ts-expect-error Repeated row locks lose the prior lock options.
q.pipe(Q.lock("update"), Q.lock("share"))
// @ts-expect-error A second projection would retain stale dependencies.
Q.delete(a).pipe(Q.returning({ id: a.id }), Q.returning({ v: a.v }))
pg.render(Q.select({ n: Q.count(a.id), name: a.v }).pipe(Q.from(a), Q.groupBy(a.id)))
// @ts-expect-error PostgreSQL can't infer a base primary key through a derived table.
pg.render((() => {
  const nested = Q.select({ id: a.id, v: a.v }).pipe(Q.from(a), Q.as("nested"))
  return Q.select({ n: Q.count(1), v: nested.v }).pipe(Q.from(nested), Q.groupBy(nested.id))
})())
// @ts-expect-error The pagination expression cannot refer to the row even before FROM.
pg.render(Q.select({ id: a.id }).pipe(Q.limit(a.x), Q.from(a)))
// @ts-expect-error MySQL restricts LIMIT to literals and parameters.
my.render(q.pipe(Q.limit(Q.add(1, 2))))
pg.render(q.pipe(Q.limit(Q.add(1, 2))))
sq.render(q.pipe(Q.offset(-1)))
const empty = Q.select({}).pipe(Q.from(a))
pg.render(empty)
// @ts-expect-error SQLite has no zero-column SELECT.
sq.render(empty)
// @ts-expect-error MySQL has no zero-column SELECT.
my.render(empty)
// @ts-expect-error A persisted view needs a named result field.
Pg.View.make("empty", empty)

q.pipe(Checked.requireBoundColumns)
const free = Q.column("absent", Type.int())
// @ts-expect-error Explicitly unqualified input in a predicate.
q.pipe(Q.where(Q.eq(free, 1)), Checked.requireBoundColumns)
// @ts-expect-error Free input inside a subquery.
Q.select({ n: Q.scalar(Q.select({ n: free })) }).pipe(Checked.requireBoundColumns)

// SQL output aliases include explicit aliases and the flattened path of nested selections.
const alias = Q.column("bucket", Type.int())
const renamed = Q.select({ key: Q.as(a.id, "bucket"), data: { amount: a.x } }).pipe(Q.from(a))
pg.render(renamed.pipe(Q.distinct(), Q.orderBy(alias), Q.orderBy(Q.column("data__amount", Type.int()))))
pg.render(renamed.pipe(Pg.Query.distinctOn(a.id), Q.orderBy(alias)))
pg.render(renamed.pipe(Q.distinct(), Q.orderBy(Q.column("id", Type.int()))))
pg.render(renamed.pipe(Q.orderBy(a.id), Pg.Query.distinctOn(alias)))
// @ts-expect-error An explicit alias replaces the object key.
pg.render(renamed.pipe(Q.distinct(), Q.orderBy(Q.column("key", Type.int()))))
// @ts-expect-error The alias resolves to id, not x.
pg.render(renamed.pipe(Pg.Query.distinctOn(a.x), Q.orderBy(alias)))

declare const flag: boolean
const choice = flag ? a.x : a.id
const namedChoice = Q.select({ bucket: choice }).pipe(Q.from(a), Q.distinct(), Q.orderBy(alias))
pg.render(namedChoice)
my.render(namedChoice)
const unqualifiedX = Q.column("x", Type.int())
pg.render(q.pipe(Pg.Query.distinctOn(a.x), Q.orderBy(unqualifiedX)))
pg.render(q.pipe(Pg.Query.distinctOn(unqualifiedX), Q.orderBy(a.x)))
pg.render(q.pipe(on, Q.orderBy(choice)))
// @ts-expect-error One conditional operand cannot satisfy both keys before v.
pg.render(q.pipe(on, Q.orderBy(choice), Q.orderBy(a.v)))
// @ts-expect-error One possible key does not guarantee the other.
pg.render(q.pipe(Pg.Query.distinctOn(choice), Q.orderBy(a.id)))
// @ts-expect-error A dynamic projection need not contain id.
pg.render(Q.select({ value: choice }).pipe(Q.from(a), Q.distinct(), Q.orderBy(a.id)))
const ranked = Q.rowNumber({ orderBy: [{ value: a.id }] })
pg.render(q.pipe(Pg.Query.distinctOn(ranked), Q.orderBy(ranked)))
// @ts-expect-error A window expression is not the leading column.
pg.render(q.pipe(Pg.Query.distinctOn(a.id), Q.orderBy(ranked)))

const extra = Q.add(a.id, 1)
const computed = Q.select({ extra }).pipe(Q.from(a), Q.distinct())
pg.render(computed.pipe(Q.orderBy(Q.add(a.id, 1))))
// @ts-expect-error PostgreSQL needs the exact projected expression.
pg.render(q.pipe(Q.distinct(), Q.orderBy(extra)))
// @ts-expect-error Changing a literal changes the ordering expression.
pg.render(computed.pipe(Q.orderBy(Q.add(a.id, 2))))
my.render(computed.pipe(Q.orderBy(extra)))
my.render(q.pipe(Q.distinct(), Q.orderBy(extra)))
my.render(renamed.pipe(Q.distinct(), Q.orderBy(Q.add(alias, 1))))
// @ts-expect-error The primary key does not excuse an unprojected ORDER BY input.
my.render(q.pipe(Q.orderBy(a.x), Q.distinct()))
// @ts-expect-error An expression over a hidden input is still invalid.
my.render(q.pipe(Q.distinct(), Q.orderBy(Q.add(a.id, a.x))))
// @ts-expect-error Selecting a calculation does not select its operands.
my.render(computed.pipe(Q.orderBy(a.id)))
const other = T.alias(a, "other")
const local = Q.scalar(Q.select({ x: other.x }).pipe(Q.from(other), Q.limit(1)))
my.render(q.pipe(Q.distinct(), Q.orderBy(local)))
// @ts-expect-error The inner SELECT still references an unselected column of this query.
my.render(q.pipe(Q.distinct(), Q.orderBy(Q.scalar(Q.select({ x: a.x })))))
const invalidDistinct = q.pipe(Q.distinct(), Q.orderBy(a.x), Q.as("invalid_distinct"))
// @ts-expect-error Nested dialect restrictions survive a derived table.
my.render(Q.select({ id: invalidDistinct.id }).pipe(Q.from(invalidDistinct)))
// @ts-expect-error Nested dialect restrictions survive a derived table.
pg.render(Q.select({ id: invalidDistinct.id }).pipe(Q.from(invalidDistinct)))
sq.render(Q.select({ id: invalidDistinct.id }).pipe(Q.from(invalidDistinct)))

const composite = T.make("pairs", { owner: C.int(), slot: C.int(), value: C.int() }).pipe(
  T.primaryKey(t => [t.owner, t.slot])
)
const counts = Q.select({ n: Q.count(1), v: composite.value }).pipe(Q.from(composite))
pg.render(counts.pipe(Q.groupBy(composite.slot, composite.owner)))
// @ts-expect-error A proper subset of the primary key is insufficient.
pg.render(counts.pipe(Q.groupBy(composite.owner)))
const secondary = composite.pipe(Unique.make((t: typeof composite) => t.owner).pipe(Pg.Unique.deferrable))
pg.render(Q.select({ value: secondary.value }).pipe(Q.from(secondary), Q.groupBy(secondary.owner, secondary.slot)))
const pairAlias = T.alias(composite, "pair_alias")
pg.render(Q.select({ v: pairAlias.value }).pipe(Q.from(pairAlias), Q.groupBy(pairAlias.owner, pairAlias.slot)))
const deferred = T.make("deferred", { id: C.int(), value: C.int() }).pipe(
  PrimaryKey.make(t => t.id).pipe(Pg.PrimaryKey.deferrable)
)
// @ts-expect-error A deferrable primary key does not prove functional dependency.
pg.render(Q.select({ v: deferred.value }).pipe(Q.from(deferred), Q.groupBy(deferred.id)))
const unique = T.make("candidate", { id: C.int().pipe(C.unique), value: C.int() })
// @ts-expect-error Even non-null UNIQUE columns are not primary keys.
pg.render(Q.select({ v: unique.value }).pipe(Q.from(unique), Q.groupBy(unique.id)))
// @ts-expect-error Grouping a primary key does not determine columns from another binding.
pg.render(Q.select({ v: other.v }).pipe(Q.from(a), Q.crossJoin(other), Q.groupBy(a.id)))
pg.render(Q.select({ n: Q.count(1), v: Q.add(a.x, 1) }).pipe(Q.from(a), Q.groupBy(a.x)))
// @ts-expect-error Every local operand needs to be grouped.
pg.render(Q.select({ n: Q.count(1), v: Q.add(a.x, a.id) }).pipe(Q.from(a), Q.groupBy(a.x)))

const page = Statement.make({ size: a.id }, ({ size }) => q.pipe(Q.limit(size)))
My.Compiler.compile(page).bind({ size: 2 })
pg.render(q.pipe(Q.limit(0), Q.offset(1)))
my.render(q.pipe(Q.limit(1), Q.offset(0)))
sq.render(q.pipe(Q.limit(-1), Q.offset(-1)))
// @ts-expect-error SQLite's negative sentinel cannot be used with PostgreSQL.
pg.render(q.pipe(Q.limit(-1)))
// @ts-expect-error MySQL has no negative offset sentinel.
my.render(q.pipe(Q.offset(-1)))
// @ts-expect-error Negative values wrapped as literals still count.
pg.render(q.pipe(Q.offset(Q.literal(-1))))
// @ts-expect-error A known fraction is not a valid page size.
q.pipe(Q.limit(1.5))
// @ts-expect-error A known fraction is not a valid offset.
q.pipe(Q.offset(Q.literal(0.5)))
// @ts-expect-error Window results are unavailable in a page clause.
q.pipe(Q.limit(Q.rowNumber({ orderBy: [{ value: a.id }] })))
// @ts-expect-error Row-dependent expressions cannot determine the offset.
q.pipe(Q.offset(Q.add(a.x, 1)))
// @ts-expect-error MySQL restricts offset to literals and parameters.
my.render(q.pipe(Q.offset(Q.add(1, 1))))
const update = Q.update(a, { v: "yes" })
my.render(update.pipe(My.Query.limit(1)))
// @ts-expect-error A MySQL mutation also needs an integer size.
update.pipe(My.Query.limit(-1))
// @ts-expect-error MySQL mutation LIMIT cannot be a calculation.
my.render(update.pipe(My.Query.limit(Q.add(1, 1))))
// @ts-expect-error DELETE cannot use an input column in LIMIT.
Q.delete(a).pipe(My.Query.limit(a.id))
const updatePage = Statement.make({ size: a.id }, ({ size }) => update.pipe(My.Query.limit(size)))
My.Compiler.compile(updatePage).bind({ size: 1 })

// @ts-expect-error The empty SELECT is invalid even when nested under EXISTS.
sq.render(Q.select({ found: Q.exists(empty) }))
pg.render(Q.select({ found: Q.exists(empty) }))
// @ts-expect-error A free ORDER BY identifier is opaque to the strict opt-in.
renamed.pipe(Q.orderBy(alias), Checked.requireBoundColumns)
Q.createTable(T.make("generated", { x: C.int(), y: C.int().pipe(C.generated(Q.add(Q.column("x", Type.int()), 1))) }))
  .pipe(Checked.requireBoundColumns)
// @ts-expect-error Only one DISTINCT clause is allowed.
q.pipe(Q.distinct(), Q.distinct())
// @ts-expect-error Only one DISTINCT ON clause is allowed.
q.pipe(on, on)
// @ts-expect-error A second offset would replace the first.
q.pipe(Q.offset(1), Q.limit(2), Q.offset(3))
// @ts-expect-error A second mutation page size would replace the first.
update.pipe(My.Query.limit(1), My.Query.limit(2))
// @ts-expect-error A second conflict handler would replace the first.
Q.insert(a, { id: 1, v: "v", x: 2 }).pipe(Q.onConflict("id"), Q.onConflict("id"))
// Defaults are typed replacements. Installing the second drops the first dependency.
const replaced = C.int().pipe(My.Column.default(free), C.default(Q.literal(2)))
pg.render(Q.createTable(T.make("replaced", { result: replaced })))
q.pipe(Q.where(Q.gt(a.x, 0)), Q.where(Q.gt(a.id, 0)), Q.orderBy(a.id), Q.orderBy(a.x))

// Aggregate modifiers form part of the projected expression.
const n = Q.count(a.id)
const positive = Aggregate.filter(Q.gt(a.x, 0))
const negative = Aggregate.filter(Q.lt(a.x, 0))
const pos = n.pipe(positive)
const neg = n.pipe(negative)
const positives = Q.select({ pos }).pipe(Q.from(a), Q.distinct())
pg.render(positives.pipe(Q.orderBy(pos)))
pg.render(positives.pipe(Q.orderBy(Q.count(a.id).pipe(Aggregate.filter(Q.gt(a.x, 0))))))
// @ts-expect-error The unfiltered count is not projected.
pg.render(positives.pipe(Q.orderBy(n)))
// @ts-expect-error An extra filter also changes the ordering expression.
pg.render(Q.select({ n }).pipe(Q.from(a), Q.distinct(), Q.orderBy(pos)))
// @ts-expect-error Different predicates cannot share one projection.
pg.render(positives.pipe(Q.orderBy(neg)))
// @ts-expect-error The filter identity includes the predicate's literal.
pg.render(positives.pipe(Q.orderBy(n.pipe(Aggregate.filter(Q.gt(a.x, 1))))))
// @ts-expect-error A scalar wrapper preserves the distinction.
pg.render(Q.select({ check: Q.isNotNull(pos) }).pipe(Q.from(a), Q.distinct(), Q.orderBy(Q.isNotNull(neg))))
// @ts-expect-error DISTINCT inside the call changes the rows counted.
pg.render(positives.pipe(Q.orderBy(n.pipe(positive, Aggregate.distinct))))
const sorted = n.pipe(Aggregate.orderBy(a.id), Aggregate.orderBy(a.x, "desc"), positive)
const orderedCounts = Q.select({ sorted }).pipe(Q.from(a), Q.distinct())
pg.render(orderedCounts.pipe(Q.orderBy(n.pipe(positive, Aggregate.orderBy(a.id, "asc"), Aggregate.orderBy(a.x, "desc")))))
// @ts-expect-error The order of terms matters.
pg.render(orderedCounts.pipe(Q.orderBy(n.pipe(positive, Aggregate.orderBy(a.x, "desc"), Aggregate.orderBy(a.id)))))
// @ts-expect-error The direction of each term matters.
pg.render(orderedCounts.pipe(Q.orderBy(n.pipe(positive, Aggregate.orderBy(a.id), Aggregate.orderBy(a.x)))))
const list = Pg.Function.arrayAgg(a.id)
pg.render(Q.select({ ids: list.pipe(positive) }).pipe(Q.from(a), Q.distinct(), Q.orderBy(list.pipe(positive))))
// @ts-expect-error Native PostgreSQL aggregate calls retain their modifiers.
pg.render(Q.select({ ids: list.pipe(positive) }).pipe(Q.from(a), Q.distinct(), Q.orderBy(list.pipe(negative))))
const star = Pg.Function.defineAggregate({ name: "count", parameters: [], returns: Pg.Type.int8(), nullability: "never" })
const custom = Q.select({ pos: star().pipe(positive) }).pipe(Q.from(a), Q.distinct())
pg.render(custom.pipe(Q.orderBy(star().pipe(positive))))
// @ts-expect-error Registered aggregate routines also distinguish filters.
pg.render(custom.pipe(Q.orderBy(star().pipe(negative))))
const p25 = Pg.Function.percentileCont(0.25, a.id)
const quantiles = Q.select({ p25 }).pipe(Q.from(a), Q.distinct())
pg.render(quantiles.pipe(Q.orderBy(Pg.Function.percentileCont(0.25, a.id, "asc"))))
// @ts-expect-error WITHIN GROUP direction participates in the order identity.
pg.render(quantiles.pipe(Q.orderBy(Pg.Function.percentileCont(0.25, a.id, "desc"))))
// @ts-expect-error The percentile is also part of the function call.
pg.render(quantiles.pipe(Q.orderBy(Pg.Function.percentileCont(0.75, a.id))))

// Explicit type arguments and optional directions still work for reusable calls.
const explicit = n.pipe(Aggregate.orderBy<typeof a.x>(a.x, "desc"))
const explicitP50 = Pg.Function.percentileCont<typeof a.id>(0.5, a.id, "desc")
declare const direction: "desc" | undefined
const dynamic = n.pipe(Aggregate.orderBy(a.x, direction))
pg.render(Q.select({ explicit, explicitP50, dynamic }).pipe(
  Q.from(a), Q.distinct(), Q.orderBy(explicit), Q.orderBy(explicitP50), Q.orderBy(dynamic)
))
