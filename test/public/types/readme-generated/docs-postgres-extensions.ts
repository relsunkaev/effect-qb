// Generated from docs/postgres-extensions.md.
import { Column, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Trigram from "effect-qb/postgres/trigram"

const books = Table.make("books", {
  id: Column.int(),
  title: Column.text()
})

const search = (term: string) =>
  Query.select({
    id: books.id,
    title: books.title,
    score: Trigram.similarity(books.title, term)
  }).pipe(
    Query.from(books),
    Query.where(Trigram.matches(books.title, term)),
    Query.orderBy(Trigram.distance(books.title, term)),
    Query.limit(10)
  )

const query = search("southern")
const { sql, params } = Pg.Renderer.make().render(query)
const required = Query.analyze(query).extensions // ["pg_trgm"]

const similarity = Pg.Function.define({
  extension: "pg_trgm",
  readOnly: true,
  name: "similarity",
  parameters: [Type.text(), Type.text()],
  returns: Pg.Type.float4(),
  nullability: "propagate"
})
const matches = Pg.Operator.binary({
  extension: "pg_trgm",
  readOnly: true,
  operator: "%",
  left: Type.text(),
  right: Type.text(),
  result: Pg.Type.bool(),
  nullability: "propagate"
})
const best = Pg.Function.defineAggregate({
  name: "max",
  readOnly: true,
  parameters: [Pg.Type.float4()],
  returns: Pg.Type.float4()
})

const top = Query.select({ score: best(similarity(books.title, "sea")) }).pipe(
  Query.from(books),
  Query.where(matches(books.title, "sea"))
)
type Top = Query.ResultRow<typeof top> // { readonly score: number | null }

import * as Schema from "effect/Schema"
import { Cast } from "effect-qb"

const key = Pg.Type.define({
  name: "pg_catalog.text",
  schema: Schema.NumberFromString
})
const keys = Table.make("keys", { id: key.column() })
const write = Query.insert(keys, { id: 42 })
const stored = Pg.Renderer.make().render(write).params // ["42"]

const read = Query.select({ id: keys.id, other: Cast.to("13", key) }).pipe(
  Query.from(keys)
)
type Row = Query.ResultRow<typeof read> // { readonly id: number, readonly other: number }

export {}
