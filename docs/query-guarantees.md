# Choosing stronger query guarantees

Ordinary queries check the SQL the library can model. Use `Checked` when
a particular operation needs a stronger promise, such as returning at most
one row or sorting pages without ties. These checks use the constraints you
declared. Keep those declarations consistent with the deployed database.

## Read one value

```ts
import { Checked, Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Relation from "effect-qb/relations"

const users = Table.make("users", {
  id: Column.int().pipe(Column.primaryKey),
  name: Column.text()
})
const posts = Table.make("posts", {
  id: Column.int().pipe(Column.primaryKey),
  authorId: Column.int().pipe(Column.references(() => users.id)),
  score: Column.int().pipe(Column.nullable)
})

const byId = Query.select({ name: users.name }).pipe(
  Query.from(users),
  Query.where(Query.eq(users.id, 7))
)
const name = Checked.strictScalar(byId)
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
functions require accurate caller declarations. See [query compilation](query-compilation.md)
for driver capabilities and [PostgreSQL extensions](postgres-extensions.md)
for custom storage and function contracts.
