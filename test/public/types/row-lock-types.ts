import { Column, Query as Q, Statement, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"

const a = Table.make("a", { id: Column.int() })
const b = Table.alias(a, "b")
const q = Q.select({ id: a.id }).pipe(Q.from(a))
const lock = Q.lock("update")
const join = Q.eq(a.id, b.id)
const distinct = q.pipe(Q.distinct())
const grouped = q.pipe(Q.groupBy(a.id))
const count = Q.select({ count: Q.count(a.id) }).pipe(Q.from(a))
const ranked = Q.select({ row: Q.rowNumber({ orderBy: [{ value: a.id }] }) }).pipe(Q.from(a))
const limited = q.pipe(lock, Q.leftJoin(b, join))
const set = Q.unionAll(q, q.pipe(lock))
const derived = distinct.pipe(Q.as("derived"))
const lateral = grouped.pipe(Q.lateral("lat"))
const fromSet = Q.union(q, q).pipe(Q.as("alternatives"))
const fromAggregate = count.pipe(Q.as("totals"))
const cte = distinct.pipe(Q.with("cte"))
const pg = Pg.Executor.make()
const my = My.Executor.make()
const innerLock = q.pipe(lock, Q.innerJoin(b, join))
const exists = q.pipe(Q.where(Q.exists(innerLock)))
pg.execute(innerLock)
pg.execute(exists.pipe(Q.distinct()))
pg.execute(Q.union(q, exists))
pg.execute(Q.select({ id: cte.id }).pipe(Q.from(cte), lock))
pg.execute(Q.select({ exists: Q.exists(grouped) }).pipe(Q.from(b), lock))
pg.execute(q.pipe(Q.when(false, Q.distinct()), lock))
declare const flag: boolean
const either = flag ? q.pipe(lock) : distinct
const pgAlternative: Q.DialectsOf<typeof either> = "postgres"
pg.execute(either)
my.execute(limited)
my.execute(set)
my.execute(grouped.pipe(lock))
my.execute(ranked.pipe(lock))
my.execute(count.pipe(Q.lock("share")))

// @ts-expect-error A PostgreSQL lock cannot cover the nullable side of a join.
pg.execute(limited)
// @ts-expect-error Locks and DISTINCT are incompatible, in either order.
pg.prepare(q.pipe(lock, Q.distinct()))
// @ts-expect-error The condition can add DISTINCT before locking.
pg.prepare(q.pipe(Q.when(flag, Q.distinct()), lock))
// @ts-expect-error DISTINCT ON also restricts FOR SHARE.
pg.execute(q.pipe(Pg.Query.distinctOn(a.id), Q.lock("share")))
// @ts-expect-error Aggregation disallows PostgreSQL row locking.
pg.prepare(Statement.make({}, () => count.pipe(lock)))
// @ts-expect-error A grouped query without aggregates also disallows locks.
pg.execute(grouped.pipe(lock))
// @ts-expect-error Window functions disallow locks.
pg.execute(ranked.pipe(lock))
// @ts-expect-error A HAVING clause also groups a constant projection.
pg.execute(Q.select({ flag: Q.literal(true) }).pipe(lock, Q.having(true)))
// @ts-expect-error Even an unprojected window in ORDER BY disallows row locking.
pg.execute(q.pipe(lock, Q.orderBy(Q.rowNumber({ orderBy: [{ value: a.id }] }))))
// @ts-expect-error A lock on a direct set operand is illegal.
pg.execute(set)
// @ts-expect-error The lock extends into a derived table.
pg.execute(Q.select({ id: derived.id }).pipe(Q.from(derived), lock))
// @ts-expect-error Locks propagate to a lateral source.
pg.execute(q.pipe(Q.crossJoin(lateral), lock))
// @ts-expect-error A derived set is not lockable.
pg.execute(Q.select({ id: fromSet.id }).pipe(Q.from(fromSet), lock))
// @ts-expect-error The lock also covers an aggregate FROM subquery.
pg.execute(Q.select({ count: fromAggregate.count }).pipe(Q.from(fromAggregate), lock))
// @ts-expect-error A query that is itself invalid remains invalid in a subquery.
pg.execute(Q.select({ present: Q.exists(limited) }))
// @ts-expect-error The incompatibility survives Statement.make and the compiler boundary.
Pg.Compiler.compile(Statement.make({}, () => limited))
