# Query hierarchical paths with PostgreSQL ltree

Store a category as a dot-separated path such as `Shop.Books.Maps`. A subtree
lookup then needs a single predicate. Install `ltree` once in a migration.
This example assumes the `extensions` schema already exists.

```sql
CREATE EXTENSION ltree WITH SCHEMA extensions;
```

```ts
import { Index, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Ltree from "effect-qb/postgres/ltree"

const tree = Ltree.make("extensions")
const sections = Table.make("sections", {
  path: tree.column()
}).pipe(Index.make(t => t.path).pipe(Pg.Index.using("gist")))

const branch = Pg.Executor.make().prepare(Statement.make(
  { root: sections.path },
  ({ root }) => Query.select({
    path: sections.path,
    depth: tree.depth(sections.path),
    leaf: tree.subpath(sections.path, -1)
  }).pipe(
    Query.from(sections),
    Query.where(tree.descendantOf(sections.path, root)),
    Query.orderBy(tree.depth(sections.path))
  )
))

// Includes Shop.Books itself and descendants such as Shop.Books.Maps.
const books = branch.execute({ root: "Shop.Books" })
```

`tree.ancestorOf(path, target)` finds paths on the way to a target.
Both hierarchy predicates include equality. The GiST index above supports
both predicates and `tree.matches(path, "*.Maps")`, which checks an
`lquery` pattern against the entire path. Use `tree.patternType().column()`
to store reusable patterns. PostgreSQL validates path labels and pattern syntax.

`tree.concat(path, "New")` appends a label. `tree.subpath(path, 0, 2)` returns
the first two labels. Omitting the length takes the rest of the path.
A negative offset counts back from the end.

If the extension is on PostgreSQL's search path, call `Ltree.column()` and
the other helpers directly. Otherwise `Ltree.make("extensions")` qualifies
the types, operators and functions. In either case the query keeps native
types inside SQL and returns paths and patterns as strings.

See [PostgreSQL's ltree reference](https://www.postgresql.org/docs/16/ltree.html)
for label rules, pattern syntax and index support.
