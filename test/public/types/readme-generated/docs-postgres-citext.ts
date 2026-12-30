// Generated from docs/postgres-citext.md.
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

export {}
