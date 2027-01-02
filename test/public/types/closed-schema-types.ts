import { Casing, Column, ForeignKey, Index, PrimaryKey, Query, Table, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import * as Schema from "effect/Schema"

const users = Table.make("users", {
  id: Column.int().pipe(Column.primaryKey),
  code: Column.int().pipe(Column.unique),
  score: Column.int()
})
const posts = Table.make("posts", {
  id: Column.int(),
  userId: Column.int().pipe(Column.references(() => users.id)),
  code: Column.int().pipe(Column.references(() => users.code))
})
interface Database { readonly users: typeof users; readonly posts: typeof posts }
const declarations: Database = { users, posts }
const db = Table.closedSchema(declarations)
const user: typeof users = db.users
const plan = Query.select({ id: db.posts.userId }).pipe(Query.from(db.posts))
declare const result: Query.ResultRow<typeof plan>
const id: number = result.id
// @ts-expect-error closing a schema preserves the exact result type
const invalid: string = result.id
// @ts-expect-error aliases are not schema declarations
Table.closedSchema({ alias: Table.alias(users, "u") })
// @ts-expect-error references cannot leave a closed schema
Table.closedSchema({ posts })
const scores = Table.make("scores", { score: Column.int().pipe(Column.references(() => users.score)) })
Query.createTable(scores) // open declarations can rely on an externally managed key
// @ts-expect-error the target field exists but is not a key
Table.closedSchema({ users, scores })

const accounts = Table.make("accounts", { tenant: Column.int(), id: Column.int() }).pipe(
  PrimaryKey.make(t => [t.tenant, t.id])
)
const rows = Table.make("rows", { account: Column.int(), tenant: Column.int() })
const linked = rows.pipe(ForeignKey.make(t => [t.account, t.tenant], () => [accounts.id, accounts.tenant]))
Table.closedSchema({ accounts, linked })
const partial = rows.pipe(ForeignKey.make(t => t.account, () => accounts.id), Unique.make(t => t.tenant))
// @ts-expect-error later options cannot hide an incomplete composite target
Table.closedSchema({ accounts, partial })
// @ts-expect-error direct table-level options retain their targets too
Table.closedSchema({ accounts, rows: Table.foreignKey(rows, rows.account, () => accounts.id) })
// @ts-expect-error raw options must also reference complete keys
Table.closedSchema({ accounts, rows: rows.pipe(Table.option({
  kind: "foreignKey", columns: ["account"], references: () => ({ tableName: "accounts", columns: ["id"] } as const)
})) })

const staleUsers = Table.make("users", {
  id: Column.text().pipe(Column.primaryKey),
  code: Column.int().pipe(Column.unique)
})
// @ts-expect-error a same-named table cannot substitute incompatible key storage
Table.closedSchema({ users: staleUsers, posts })
const staleAccounts = Table.make("accounts", {
  tenant: Column.int(), id: Column.text()
}).pipe(PrimaryKey.make(t => [t.tenant, t.id]))
const mixed = Table.make("mixed", { account: Column.text(), tenant: Column.int() }).pipe(
  ForeignKey.make(t => [t.account, t.tenant], () => [staleAccounts.id, staleAccounts.tenant])
)
Table.closedSchema({ accounts: staleAccounts, mixed })
// @ts-expect-error check each local column against its actual composite target
Table.closedSchema({ accounts: staleAccounts, linked })

const indexed = users.pipe(Index.make((t: typeof users) => t.score).pipe(Pg.Index.uniqueIndex))
Table.closedSchema({ users: indexed, scores })
const deferred = users.pipe(Unique.make((t: typeof users) => t.score).pipe(Pg.Unique.deferrable))
// @ts-expect-error a deferred key cannot support a reference
Table.closedSchema({ users: deferred, scores })
const conditional = users.pipe(Table.option({ kind: "index", columns: ["score"], unique: true, predicate: Query.literal(true) }))
// @ts-expect-error a partial index cannot support a reference
Table.closedSchema({ users: conditional, scores })

const app = Pg.Schema.make("app")
const appUsers = app.table("users", { id: Column.int().pipe(Column.primaryKey) })
const appPosts = app.table("posts", { user: Column.int() }, ForeignKey.make(t => t.user, () => appUsers.id))
Table.closedSchema({ appUsers, appPosts, users, posts })
// @ts-expect-error a same-named table from a different schema does not qualify
Table.closedSchema({ users, appPosts })
// @ts-expect-error attaching a schema does not erase the target
Table.closedSchema({ accounts, linked: app.withSchema(partial) })
// @ts-expect-error casing does not erase the target
Table.closedSchema({ accounts, linked: partial.pipe(Casing.withCasing("snake_case")) })

class Ledger extends Table.Class<Ledger, "public", "rows">("rows")({
  account: Column.int(), tenant: Column.int()
}) {
  static override readonly [Table.options] = [
    ForeignKey.make((t: typeof rows) => [t.account, t.tenant] as const, () => [accounts.id, accounts.tenant] as const)
  ] as const
}
Table.closedSchema({ accounts, Ledger })
// @ts-expect-error class-based keys cannot reference missing tables
Table.closedSchema({ Ledger })

const external = Table.make("external", {
  score: Column.int().pipe(Column.references(Pg.ForeignKey.references(users, t => t.score, { key: "external" })))
})
// @ts-expect-error closing a schema requires the actual key declaration
Table.closedSchema({ users, external })
Table.closedSchema({ indexed, external })

declare const choose: boolean
// @ts-expect-error a key on just one alternative is insufficient
Table.closedSchema({ scores, users: choose ? users : indexed })
// @ts-expect-error a valid table cannot hide an invalid branch with different fields
Table.closedSchema({ users, mixed: choose ? posts : scores })
// @ts-expect-error a union of targets must not erase the ineligible alternative
Table.closedSchema({ users, multi: Table.make("multi", {
  ref: Column.int().pipe(Column.references(() => choose ? users.id : users.score))
}) })

declare const dynamic: Record<string, Table.AnyTable>
Table.closedSchema(dynamic)

const mysqlId = My.Column.custom(Schema.Int, My.Type.smallint())
const mysqlParent = Table.make("mysqlParent", { id: mysqlId.pipe(Column.primaryKey) })
const mysqlChild = Table.make("mysqlChild", { id: mysqlId.pipe(Column.references(() => mysqlParent.id)) })
My.Renderer.make().render(Query.createTable(Table.closedSchema({ mysqlParent, mysqlChild }).mysqlChild))
const sqliteId = Sq.Column.custom(Schema.String, Sq.Type.clob())
const sqliteParent = Table.make("sqliteParent", { id: sqliteId.pipe(Column.unique) })
const sqliteChild = Table.make("sqliteChild", { id: sqliteId.pipe(Column.references(() => sqliteParent.id)) })
Sq.Renderer.make().render(Query.createTable(Table.closedSchema({ sqliteParent, sqliteChild }).sqliteChild))
