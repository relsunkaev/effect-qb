import * as Effect from "effect/Effect"
import { pipe } from "effect/Function"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import * as Struct from "effect/Struct"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Errors from "effect-qb/errors"
import * as Pg from "effect-qb/postgres"
import * as JsonSchema from "effect-qb/postgres/json-schema"
import * as Selection from "effect-qb/selection"

export const authors = Table.make("authors", {
  id: Column.int().pipe(Column.primaryKey),
  username: Column.text(),
  email: Column.text()
})
export const profiles = Table.make("profiles", {
  id: Column.int().pipe(Column.primaryKey),
  bio: Column.text().pipe(Column.nullable)
})
// A downstream module may export the builders themselves for later composition.
export const same = Query.eq
export const matches = Query.like
export const optionalProfile = Selection.optional(profiles.id)
export const allDetails = Selection.optional(profiles.id, profiles.columns)

const profile = Table.alias(profiles, "p")
export const summary = pipe(authors.columns, Struct.pick(["id", "username"]), Struct.renameKeys({ username: "handle" }))
export const details = pipe(profile.columns, Struct.omit(["id"]), Selection.optional(profile.id))
export const read = Query.select({ author: summary, profile: details }).pipe(
  Query.from(authors), Query.leftJoin(profile, Query.eq(authors.id, profile.id))
)
export const byId = Statement.make({ id: authors.id }, ({ id }) => read.pipe(Query.where(Query.eq(authors.id, id))))

const line = Schema.Struct({ quantity: Schema.NumberFromString }).pipe(Schema.encodeKeys({ quantity: "stored_qty" }))
export const report = JsonSchema.derive(line)
export const strict = JsonSchema.deriveStrict(line)
export const lines = Table.make("lines", {
  payload: Pg.Column.jsonb(line).pipe(Pg.Column.checkJsonSchema(report))
})

export const publish = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("update batches set published = true")
  return "published" as const
}).pipe(Pg.Executor.withNormalizedTransaction({ isolationLevel: "serializable" }))
export const conflict = (error: Pg.PostgresDriverError) => Errors.isSerializationFailure(error) ? error : undefined
