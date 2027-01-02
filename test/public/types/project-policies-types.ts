import { Checked, Column, Executor, Query as Native, Statement, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Lite from "effect-qb/sqlite"

const users = Table.make("users", {
  id: Column.int().pipe(Column.primaryKey),
  email: Column.text().pipe(Column.unique),
  code: Column.int().pipe(Column.nullable, Column.unique),
  name: Column.text()
})
const posts = Table.make("posts", { author: Column.int() })
const read = Native.select({ name: users.name }).pipe(Native.from(users))
const loose = Native.eq(posts.author, 1)
const paged = read.pipe(Native.limit(4))
const remove = Native.delete(users)

export const project = Checked.project({
  mutationFilter: true,
  connectedJoins: true,
  deterministicPagination: true,
  strictScalar: true
})
const { Query: Q } = project
export const db = Pg.Executor.make().pipe(project.executor, Executor.withTracing())
const normal = Checked.project({})
const permissive: typeof Native = normal.Query
const original: ReturnType<typeof Pg.Executor.make> = normal.executor(Pg.Executor.make())
permissive.scalar(read)
permissive.select({ name: users.name }).pipe(Native.from(users), permissive.leftJoin(posts, loose))
original.execute(paged)
original.execute(remove)

const writes = Pg.Executor.make().pipe(Checked.project({ mutationFilter: true }).executor)
// @ts-expect-error A project can require explicit whole-table consent.
writes.execute(remove)
writes.execute(remove.pipe(Q.allowAllRows))
writes.execute(remove.pipe(Q.where(Q.eq(users.id, 1))))
writes.execute(paged)
// @ts-expect-error The same filter policy applies to preparation.
db.prepare(remove)
// @ts-expect-error No bypass by compiling a write first.
db.execute(Pg.Compiler.compile(remove).bind())

const joins = Checked.project({ connectedJoins: true }).Query
const connected = Q.eq(users.id, posts.author)
export const result = Q.select({ name: users.name, author: posts.author }).pipe(
  Q.from(users), joins.leftJoin(posts, connected)
)
type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T
type ExactRow = Assert<Equal<Native.ResultRow<typeof result>, { name: string; author: number | null }>>
// @ts-expect-error A one-sided predicate does not connect the sources.
read.pipe(joins.innerJoin(posts, loose))
// @ts-expect-error Both source names in independent filters are insufficient.
read.pipe(Q.leftJoin(posts, Q.and(loose, Q.gt(users.id, 1))))
const independent = Q.and(loose, Q.eq(users.id, 1))
// @ts-expect-error A null check on independent filters does not relate the sources.
read.pipe(Q.innerJoin(posts, Q.isNotNull(independent)))
// @ts-expect-error Comparing the result with a constant does not connect the operands.
read.pipe(Q.innerJoin(posts, Q.eq(independent, true)))
// @ts-expect-error Every alternative must be connected.
read.pipe(Q.rightJoin(posts, Q.or(connected, loose)))
read.pipe(Q.innerJoin(posts, Q.between(posts.author, 1, users.id)))
read.pipe(Q.innerJoin(posts, Q.in(posts.author, users.id)))
// @ts-expect-error One alternative in the list ignores the existing source.
read.pipe(Q.innerJoin(posts, Q.in(posts.author, users.id, 1)))
read.pipe(Q.fullJoin(posts, connected))
read.pipe(Q.crossJoin(posts))
joins.scalar(read)
read.pipe(joins.limit(2))

const scalar = Checked.project({ strictScalar: true }).Query
// @ts-expect-error No evidence of at most one row.
scalar.scalar(read)
scalar.scalar(read.pipe(scalar.limit(1)))
export const byKey = Q.scalar(read.pipe(Q.where(Q.eq(users.id, 1))))
read.pipe(scalar.leftJoin(posts, loose))

const pages = Checked.project({ deterministicPagination: true })
const sqlite = Lite.Executor.make().pipe(pages.executor, Executor.readOnly)
const byId = read.pipe(Q.orderBy(users.name), Q.orderBy(users.id))
export const page = byId.pipe(Q.limit(10), Q.offset(1))
db.execute(page)
sqlite.execute(page)
My.Executor.make().pipe(pages.executor).execute(page)
db.execute(read.pipe(Q.orderBy(users.email), Q.limit(2)))
// @ts-expect-error Order must include a key.
read.pipe(Q.orderBy(users.name), pages.Query.limit(1))
declare const chooseOrder: boolean
const uncertain = chooseOrder ? byId : read.pipe(Q.orderBy(users.name))
// @ts-expect-error One ordering is missing its unique tie-breaker.
db.execute(uncertain.pipe(Native.limit(1)))
// @ts-expect-error Nullable UNIQUE columns admit ties.
read.pipe(Q.orderBy(users.code), Q.offset(2))
// @ts-expect-error Cannot prove the key of a joined result.
result.pipe(Q.orderBy(users.id), Q.limit(1))
// @ts-expect-error No order on a prebuilt plan.
sqlite.execute(paged)
// @ts-expect-error Bound plans cannot lose the check.
db.execute(Pg.Compiler.compile(paged).bind())
// @ts-expect-error Prepared statements cannot lose the check.
db.prepare(Statement.make({ n: users.id }, ({ n }) => read.pipe(Native.limit(n))))
// @ts-expect-error A repeated term is ambiguous in a cursor.
db.execute(byId.pipe(Native.orderBy(users.id), Native.limit(5)))
db.execute(read.pipe(Q.limit(0)))
db.execute(read)
pages.executor(Pg.Executor.make()).execute(remove)
pages.Query.scalar(read)
// @ts-expect-error Misspelled policy
Checked.project({ mutationFilters: true })

export const transaction = Pg.Transaction.forProject(project)
transaction(tx => tx.execute(page), { isolationLevel: "serializable" })
// @ts-expect-error A scoped write still requires consent.
transaction(tx => tx.execute(remove))
// @ts-expect-error The same rule applies in a savepoint.
Lite.Transaction.forProject(project)(tx => tx.savepoint("nested", point => point.execute(remove)))
// @ts-expect-error A prebuilt page still needs deterministic order.
My.Transaction.forProject(project)(tx => tx.execute(paged))
// @ts-expect-error Project settings cannot override read-only mode.
transaction(tx => tx.execute(remove.pipe(Q.allowAllRows)), { readOnly: true })
transaction(tx => tx.execute(remove.pipe(Q.allowAllRows)))
Pg.Transaction.run(tx => tx.execute(remove))

// @ts-expect-error The executor also checks joins composed outside the project.
db.execute(read.pipe(Native.innerJoin(posts, loose)))
// @ts-expect-error A prepared native scalar still has multiple possible rows.
db.prepare(Native.select({ name: Native.scalar(read) }))
// @ts-expect-error Bound nested queries retain their policy violations.
db.execute(Pg.Compiler.compile(Native.select({ name: Native.scalar(read) })).bind())
original.execute(Native.select({ name: Native.scalar(read) }))
db.execute(Native.select({ name: Native.scalar(read.pipe(Q.where(Q.eq(users.id, 1)))) }))
db.execute(read.pipe(Native.innerJoin(posts, connected)))

const pairs = Table.make("pairs", { a: Column.int(), b: Column.int() }).pipe(Table.primaryKey(t => [t.a, t.b]))
const alias = Table.alias(pairs, "pair")
const prefix = Q.select(alias.columns).pipe(Q.from(alias), Q.orderBy(alias.a))
// @ts-expect-error A partial composite key on an alias admits ties.
prefix.pipe(Q.limit(1))
db.execute(prefix.pipe(Q.orderBy(alias.b), Q.limit(1)))

const nullable = Table.make("nullable", { code: Column.int().pipe(Column.nullable) })
const singleNull = nullable.pipe(Unique.make((t: typeof nullable) => t.code).pipe(Pg.Unique.nullsNotDistinct))
const pgPage = Q.select(singleNull.columns).pipe(Q.from(singleNull), Q.orderBy(singleNull.code), Q.limit(1))
db.execute(pgPage)
// @ts-expect-error This nullable unique key can break ties only on PostgreSQL.
sqlite.execute(pgPage)

const different = Table.make("users", { code: Column.int() })
// @ts-expect-error Columns from another declaration cannot hide nullable key ties.
db.execute(read.pipe(Q.orderBy(different.code), Native.limit(1)))
const combined = Pg.Executor.make().pipe(
  Checked.project({ connectedJoins: true }).executor, Checked.project({ strictScalar: true }).executor
)
// @ts-expect-error A second policy cannot discard the first.
combined.execute(read.pipe(Native.innerJoin(posts, loose)))
// @ts-expect-error The second policy still applies.
combined.execute(Native.select({ name: Native.scalar(read) }))
