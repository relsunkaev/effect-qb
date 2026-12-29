# PostgreSQL case-insensitive text

Use `citext` to preserve the spelling someone entered while matching other
capitalizations and enforcing case-insensitive uniqueness. Install the extension
once through a migration. This example assumes the `extensions` schema exists.

```sql
CREATE EXTENSION citext WITH SCHEMA extensions;
```

```ts
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Citext from "effect-qb/postgres/citext"

const ci = Citext.make("extensions")
const accounts = Table.make("accounts", {
  email: ci.column().pipe(Column.unique)
})

const find = Pg.Executor.make().prepare(Statement.make(
  { email: accounts.email },
  ({ email }) => Query.select({ email: accounts.email }).pipe(
    Query.from(accounts),
    Query.where(ci.eq(accounts.email, email))
  )
))

// If the row stores "Ada@Example.org", this returns that exact spelling.
const lookup = find.execute({ email: "ada@example.org" })
const required = Query.analyze(Query.createTable(accounts)).extensions // ["citext"]
```

`Citext.make("extensions")` qualifies the column type, casts and comparison
operators. Use a lowercase unquoted schema name, as for `Pg.Type.define`.
If the extension is on PostgreSQL's `search_path`, the list of schemas it
searches for unqualified names, use `Citext.column()`, `Citext.eq()` and the
other helpers directly. Without a visible `citext` operator PostgreSQL can
fall back to a case-sensitive text operator.

Use `ci.neq(value, other)` for inequality and `ci.like(value, "Ada%")` for a
case-insensitive SQL pattern. Patterns are bound parameters. The wildcards
`%` and `_` still match any sequence and any one character, respectively.
A null operand produces SQL null. To compare an existing text column, import
`Cast` from `effect-qb` and pass `Cast.to(column, ci.type())`.

PostgreSQL folds case according to the database's `LC_CTYPE`. A different
collation can change how folded strings compare. Check the
[PostgreSQL citext limitations](https://www.postgresql.org/docs/16/citext.html#CITEXT-LIMITATIONS)
before relying on this for multilingual or full Unicode case folding.
