# Choosing stronger query guarantees

Queries infer their results from your declarations. Keep those declarations
consistent with the deployed database. Choose project settings once for
rules that depend on how your application uses SQL.

| Guarantee | When it applies |
| --- | --- |
| SQL validity and result inference | Ordinary queries check modeled clauses, column scope, types and nullability. |
| Dialect compatibility | Compilers and executors reject features unsupported by their engine. |
| Literal bounds and assignment compatibility | Ordinary writes check known values and types. Use `Column.strictInput` for additional checks on dynamic input. |
| Mutation filters | Enable `mutationFilter` for updates and deletes. Use `allowAllRows` to confirm a whole-table change. |
| Connected joins | Enable `connectedJoins` to require a link between sources. Use `crossJoin` for an intentional product. |
| Deterministic pagination | Enable `deterministicPagination` to require a unique order for pages. |
| Scalar subqueries | Enable `strictScalar` to require proof of at most one row. |
| Foreign-key targets | `Table.closedSchema` checks every declared reference against the supplied tables. |
| Transaction scope | Opt in with a dialect’s `Transaction.run` or `Transaction.forProject`. |
| Exact string equality | Declare `Column.exactStringEquality` only when the database guarantees it. |
| Custom extensions | Declare the semantics the library may assume, including volatility, read-only behavior and nullability. |

## Set project rules once

Export the builders and database handle from one module. Each setting defaults
to false. Omit any you do not need. Separate projects can use different rules
in the same process.

```ts
import { Checked, Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Relation from "effect-qb/relations"

const project = Checked.project({
  mutationFilter: true,
  connectedJoins: true,
  deterministicPagination: true,
  strictScalar: true
})
export const SQL = project.Query
export const db = Pg.Executor.make().pipe(project.executor)
export const inTransaction = Pg.Transaction.forProject(project)
```

Import these exports throughout the application. The builders check joins,
page order and scalar subqueries during composition. The executor checks
the finished plan, including queries built elsewhere, nested statements
and prepared calls. Dynamic violations throw during construction or fail
with `QueryPolicyError` before reaching the driver. The settings never
rewrite SQL. Independently created executors and `Transaction.run` use
their own defaults.

## Close a schema

```ts
const users = Table.make("users", {
  id: Column.int().pipe(Column.primaryKey),
  name: Column.text()
})
const posts = Table.make("posts", {
  id: Column.int().pipe(Column.primaryKey),
  authorId: Column.int().pipe(Column.references(() => users.id)),
  score: Column.int().pipe(Column.nullable)
})

const schema = Table.closedSchema({ users, posts })
```

Use the returned tables for DDL. Closure resolves lazy references after
all tables exist, including cycles. Every target must belong to the set,
match the local column types and cover an immediate primary or unique key.
The returned tables keep those targets even if a callback later changes.
Leave the schema open when another application owns a referenced table.

```ts
const authors = SQL.select({ name: users.name, score: posts.score }).pipe(
  SQL.from(users),
  SQL.leftJoin(posts, SQL.eq(posts.authorId, users.id))
)
const firstPage = SQL.select(users.columns).pipe(
  SQL.from(users),
  SQL.orderBy(users.name),
  SQL.orderBy(users.id),
  SQL.limit(20)
)
const rows = db.execute(firstPage)
const remove = inTransaction(tx => tx.execute(
  SQL.delete(posts).pipe(SQL.where(SQL.eq(posts.authorId, 7)))
))
```

Order before applying a limit or offset. The current proof covers one
table and requires distinct order terms covering a key without NULL ties.
A zero limit and a constant SELECT without sources need no tie-breaker.
Connected joins check operands across both sides in each alternative.
They cannot prove a predicate is selective or that a related row exists.

## Read one value

```ts
const byId = Query.select({ name: users.name }).pipe(
  Query.from(users),
  Query.where(Query.eq(users.id, 7))
)
const name = SQL.scalar(byId)
const localCheck = Checked.strictScalar(byId)
```

The primary key establishes an upper bound of one row. If no user matches,
SQL returns `NULL`. The check adds no limit. For a query with an unknown
upper bound, choose a deterministic order and limit explicitly or use
`Query.scalar` for the database's native behavior. `Query.RowCount` exposes
the possible counts as a subset of `0 | 1 | "many"`.

## Bind the intended table

```ts
const on = Query.eq(posts.authorId, users.id)
const postAuthors = Query.select({ post: posts.id, author: users.name }).pipe(
  Query.from(posts),
  Checked.connectedJoin("inner", users, on),
  Checked.requireBoundColumns
)
const author = Relation.checkedOne({ from: posts, to: users, on })
const owner = Symbol()
const mine = Query.scoped(posts, owner)
const owned = Query.select({ id: mine.id }).pipe(Query.from(mine))
```

A connected join must relate the two sides. A to-one relation also needs
a suitable key. Its `required` flag depends on evidence that a matching row
exists, including foreign keys and nullability. For writes that read another
table, finish with `Checked.requireSingleSource` to check for multiple matches.

Use `Query.scoped` on a table, alias or derived source to distinguish two
otherwise identical declarations. Keep the symbol in a constant and use
the columns returned by that call. A token is a compile-time identity. It
does not rename the table, add a SQL predicate, or enforce access control.

## Page without ties

```ts
const page = Query.select(posts.columns).pipe(
  Query.from(posts),
  Query.orderBy(posts.score, "desc"),
  Query.orderBy(posts.id),
  Query.limit(20),
  Checked.requireDeterministicOrder(posts)
)
const cursor = Checked.pageCursor(page, "postgres", [null, 17])
```

The final key breaks ties, even for a missing score. The cursor records
values, directions and dialect-specific null placement. Build the seek
predicate separately. The proof covers a single-table scan. It cannot
promise that rows stay unchanged across separate reads.

## Check a write

```ts
const added = Query.insert(users, { id: 7, name: "Cal" }).pipe(
  Checked.returningPreserved({ id: users.id })
)
const find = Statement.make({ id: users.id }, ({ id }) =>
  Query.select({ name: users.name }).pipe(
    Query.from(users),
    Query.where(Query.eq(users.id, id))
  )
)
const bound = Pg.Compiler.compile(find).bind({ id: 7 })
```

`returningPreserved` checks supported assigned literals against decoded
rows. A trigger that changes the value causes a decoding error. Use ordinary
`Query.returning` if a trigger may supply the value. Neither operation
automatically rolls back a completed write. Use a transaction for that.

Supply application values to columns with codecs. SQL expressions and JSON
property paths operate on stored values. Use `Column.strictInput` for
additional input checks and `Column.checkValue` to validate a dynamic value.
String comparisons can match distinct values under a database collation.
Only declare `Column.exactStringEquality` when equality implies identical
strings, including case and trailing spaces.

For PostgreSQL conflict handling, `Pg.Query.conflictConstraint` and
`Pg.Query.conflictIndex` select declared arbiters. Set `checkDuplicateKeys`
for literal batches when keys can be compared locally. The database still
decides equality under custom collations, expression indexes and triggers.
MySQL's `onDuplicateKeyUpdate` responds to any conflicting unique key.

## Keep database work together

```ts
const transaction = Pg.Transaction.run(tx =>
  tx.savepoint("read_author", point => point.execute(byId)),
  { readOnly: true, isolationLevel: "repeatable read" }
)
```

Use the callback's executor for every operation that depends on that
connection. The outer transaction owns isolation, commit and rollback.
Read-only scopes restrict modeled writes and locking. Opaque SQL and custom
functions require accurate caller declarations. PostgreSQL generated
columns, index expressions and partial indexes require explicit
`volatility: "immutable"` for custom routines and operators. An optional
flag cannot establish that guarantee. See [query compilation](query-compilation.md)
for driver capabilities and [PostgreSQL extensions](postgres-extensions.md)
for custom storage and function contracts.
