// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 582-611

// README.md:582-611
import { pipe } from "effect/Function"
import * as Struct from "effect/Struct"
import { Column, Query, Selection, Table } from "effect-qb"

const authors = Table.make("authors", {
  id: Column.int(), username: Column.text(), email: Column.text()
})
const profiles = Table.make("profiles", {
  authorId: Column.int(), bio: Column.text().pipe(Column.nullable)
})

const author = pipe(
  authors.columns,
  Struct.pick(["id", "username"]),
  Struct.renameKeys({ username: "handle" })
)
const profile = pipe(
  profiles.columns,
  Struct.omit(["authorId"]),
  Selection.optional(profiles.authorId)
)
const read = Query.select({ author, profile }).pipe(
  Query.from(authors),
  Query.leftJoin(profiles, Query.eq(profiles.authorId, authors.id))
)

type Profile = Query.ResultRow<typeof read>["profile"]
// { readonly bio: string | null } | null

export {};
