// Generated from docs/postgres-ltree.md.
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

export {}
