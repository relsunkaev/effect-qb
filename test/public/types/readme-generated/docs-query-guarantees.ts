// Generated from docs/query-guarantees.md.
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

const page = Query.select(posts.columns).pipe(
  Query.from(posts),
  Query.orderBy(posts.score, "desc"),
  Query.orderBy(posts.id),
  Query.limit(20),
  Checked.requireDeterministicOrder(posts)
)
const cursor = Checked.pageCursor(page, "postgres", [null, 17])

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

const transaction = Pg.Transaction.run(tx =>
  tx.savepoint("read_author", point => point.execute(byId)),
  { readOnly: true, isolationLevel: "repeatable read" }
)

export {}
