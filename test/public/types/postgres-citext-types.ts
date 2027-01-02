import { Cast, Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Citext from "effect-qb/postgres/citext"
import * as Sq from "effect-qb/sqlite"

const ci = Citext.make("extensions")
const accounts = Table.make("accounts", {
  email: ci.column().pipe(Column.unique),
  alias: ci.column().pipe(Column.nullable),
  display: Column.text().pipe(Column.exactStringEquality)
})

const local: "citext" = Citext.type().kind
const qualified: "extensions.citext" = ci.type().kind
const email = ci.eq(accounts.email, "alice@example.org")
const lookup = Query.select({
  email: accounts.email,
  equal: email,
  matches: ci.like(accounts.alias, "AL%"),
  other: ci.neq(accounts.email, null),
  name: Cast.to(accounts.display, ci.type())
}).pipe(Query.from(accounts), Query.where(email))
Pg.Renderer.make().render(lookup)

const row: Query.ResultRow<typeof lookup> = {
  email: "Alice@example.org", equal: true, matches: null, other: null, name: "Alice"
}
const projected: {
  email: string; equal: boolean; matches: boolean | null; other: null; name: string
} = row
// @ts-expect-error Case-insensitive equality does not imply the stored spelling.
const exact: "alice@example.org" = row.email
// @ts-expect-error Matching a nullable column can produce null.
const required: boolean = row.matches
// @ts-expect-error Non-null arguments cannot yield null.
const missing: typeof row.equal = null

const find = Pg.Compiler.compile(Statement.make({ email: accounts.email }, ({ email }) =>
  Query.select({ email: accounts.email }).pipe(Query.from(accounts), Query.where(ci.eq(accounts.email, email)))))
find.bind({ email: "bob@example.org" })
// @ts-expect-error Prepared operands must be strings.
find.bind({ email: 1 })
// @ts-expect-error Inserts must be strings.
Query.insert(accounts, { email: 1, display: "Alice" })
// @ts-expect-error Reject non-string literals.
ci.eq(accounts.email, 42)
// @ts-expect-error A text column needs an explicit cast.
ci.like(accounts.display, "%")
// @ts-expect-error The unqualified type and the qualified one can refer to different installations.
Citext.eq(accounts.email, "x")
// @ts-expect-error A comparison still requires its table.
Pg.Renderer.make().render(Query.select({ email }))
// @ts-expect-error PostgreSQL-only even with just string operands.
Sq.Renderer.make().render(Query.select({ matches: Citext.eq("A", "a") }))
// @ts-expect-error Use make() to select the search path.
Citext.make("")
void [local, qualified, projected, exact, required, missing]

const users = Table.make("users", { email: Citext.column().pipe(Column.nullable) })
const select = Query.select({ email: users.email }).pipe(Query.from(users))
const forward = select.pipe(Query.where(Query.eq(users.email, "test")))
const reverse = select.pipe(Query.where(Query.eq("test", users.email)))
const notDistinct = select.pipe(Query.where(Query.isNotDistinctFrom(users.email, "test")))
const member = select.pipe(Query.where(Query.in(users.email, "test", "other")))
const matchesAll: Query.ResultRow<typeof forward> & Query.ResultRow<typeof reverse> &
  Query.ResultRow<typeof notDistinct> & Query.ResultRow<typeof member> = { email: "TesT" }
// @ts-expect-error Ordinary equality still rules out SQL NULL.
const nullEmail: Query.ResultRow<typeof forward> = { email: null }
const distinct = select.pipe(Query.where(Query.isDistinctFrom(users.email, "test")))
const absent: Query.ResultRow<typeof distinct> = { email: null }
const qualifiedLookup = Query.select({ alias: accounts.alias, display: accounts.display }).pipe(
  Query.from(accounts), Query.where(Query.and(Query.eq(accounts.alias, "test"), Query.eq(accounts.display, "Ada")))
)
const qualifiedRow: Query.ResultRow<typeof qualifiedLookup> = { alias: "TesT", display: "Ada" }
const exactDisplay: "Ada" = qualifiedRow.display
void [matchesAll, nullEmail, absent, exactDisplay]
