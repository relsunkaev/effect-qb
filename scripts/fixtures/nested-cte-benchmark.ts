import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const users = Table.make("users", { id: Column.int(), active: Column.boolean() })
const posts = Table.make("posts", { id: Column.int(), owner: Column.int() })

const active = Query.select({ id: users.id }).pipe(
  Query.from(users), Query.where(Query.eq(users.active, true)), Query.with("active")
)
const joinedRows = Query.select({ user: active.id, post: posts.id }).pipe(
  Query.from(active), Query.leftJoin(posts, Query.eq(active.id, posts.owner))
)
const joined = joinedRows.pipe(Query.with("joined"))
const published = Query.select({ user: joined.user, post: joined.post }).pipe(
  Query.from(joined), Query.where(Query.isNotNull(joined.post)), Query.with("published")
)
const results = Query.select({ user: published.user, post: published.post }).pipe(
  Query.from(published), Query.orderBy(published.post), Query.limit(10)
)
Pg.Compiler.compile(results)

declare const before: Query.ResultRow<typeof joinedRows>
declare const after: Query.ResultRow<typeof results>
const user: number = after.user
const post: number = after.post
// @ts-expect-error the left join can miss before the last CTE filters it
const required: number = before.post
// @ts-expect-error CTEs preserve the original numeric key
const invalid: string = after.user
