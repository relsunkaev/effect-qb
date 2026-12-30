import { Cast, Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Ltree from "effect-qb/postgres/ltree"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const tree = Ltree.make("extensions")
const sections = Table.make("sections", {
  path: tree.column(),
  pattern: tree.patternType().column().pipe(Column.nullable),
  title: Column.text(),
  offset: Column.int().pipe(Column.nullable)
})
const path: "ltree" = Ltree.type().kind
const custom: "extensions.ltree" = tree.type().kind
const pattern: "extensions.lquery" = tree.patternType().kind
const leaf = tree.subpath(sections.path, -1)
const lookup = Query.select({
  leaf,
  first: tree.subpath(sections.path, sections.offset, 1),
  depth: tree.depth(tree.concat(sections.path, "New")),
  matches: tree.matches(sections.path, sections.pattern),
  ancestor: tree.ancestorOf(sections.path, Cast.to(sections.title, tree.type())),
  missing: tree.subpath(sections.path, 0, null)
}).pipe(Query.from(sections), Query.where(tree.descendantOf(sections.path, "Shop")))
Pg.Renderer.make().render(lookup)
const row: Query.ResultRow<typeof lookup> = {
  leaf: "Books", first: null, depth: 3, matches: null, ancestor: false, missing: null
}
const projected: {
  leaf: string; first: string | null; depth: number; matches: boolean | null; ancestor: boolean; missing: null
} = row
// @ts-expect-error The nullable offset can make the subpath null.
const required: string = row.first
// @ts-expect-error The two-argument form with non-null inputs never returns null.
const absent: typeof row.leaf = null
// @ts-expect-error Non-null path arguments produce a non-null predicate.
const unknown: typeof row.ancestor = null

const find = Pg.Compiler.compile(Statement.make({ root: sections.path }, ({ root }) =>
  Query.select({ leaf }).pipe(Query.from(sections), Query.where(tree.descendantOf(sections.path, root)))))
find.bind({ root: "Shop" })
// @ts-expect-error Bound paths are strings.
find.bind({ root: 1 })
// @ts-expect-error An lquery column cannot be a path.
tree.ancestorOf(sections.pattern, sections.path)
// @ts-expect-error A path expression cannot be an lquery pattern.
tree.matches(sections.path, leaf)
// @ts-expect-error Ordinary text requires an explicit cast.
tree.depth(sections.title)
// @ts-expect-error The search path can resolve a different extension.
Ltree.descendantOf(sections.path, "Shop")
// @ts-expect-error The length must be an integer expression or number.
tree.subpath(sections.path, 0, sections.title)
// @ts-expect-error Missing offset.
tree.subpath(sections.path)
// @ts-expect-error Paths must be strings on insert.
Query.insert(sections, { path: ["Shop"], title: "Store" })
// @ts-expect-error The nested expression retains the column dependency.
Pg.Renderer.make().render(Query.select({ leaf }))
// @ts-expect-error PostgreSQL-only even without a column.
My.Renderer.make().render(Query.select({ path: Ltree.concat("Shop", "Books") }))
// @ts-expect-error A pattern predicate requires PostgreSQL.
Sq.Renderer.make().render(Query.select({ found: Ltree.matches("Shop", "*") }))
// @ts-expect-error Use make() for unqualified names.
Ltree.make("")
void [path, custom, pattern, projected, required, absent, unknown]
