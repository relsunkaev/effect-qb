// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 1231-1255

// README.md:1231-1255
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const books = Table.make("books", {
  id: Column.int().pipe(Column.primaryKey),
  title: Column.text()
})

const byId = Statement.make({ id: books.id }, ({ id }) =>
  Query.select({ title: books.title }).pipe(
    Query.from(books),
    Query.where(Query.eq(books.id, id))
  )
)

const reader = Pg.Executor.make().pipe(Pg.Executor.readOnly)
const lookup = reader.prepare(byId)
const first = lookup.execute({ id: 10 })
const second = lookup.execute({ id: 20 })

const compiled = Pg.Compiler.compile(byId)
const bound = compiled.bind({ id: 30 })
const third = reader.execute(bound)

export {};
