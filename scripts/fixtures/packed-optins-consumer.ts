import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import { Query, Selection, type Table } from "effect-qb"
import type * as Pg from "effect-qb/postgres"
import type * as JsonSchema from "effect-qb/postgres/json-schema"
import * as Sq from "effect-qb/sqlite"
import {
  allDetails, authors, byId, conflict, details, lines, matches, optionalProfile, profiles, publish,
  read, report, same, strict, summary, sql, pg, transaction, schema, recent, mysql, sqlite
} from "./dist/optins.js"
import * as Standalone from "./dist/optins-standalone.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T
type Row = {
  readonly author: { readonly id: number; readonly handle: string }
  readonly profile: { readonly bio: string | null } | null
}
type Joined = Expect<Equal<Query.ResultRow<typeof read>, Row>>
type SameSignature = Expect<Equal<typeof Standalone.same, typeof same>>
type LikeSignature = Expect<Equal<typeof Standalone.matches, typeof matches>>
const prepared = Sq.Executor.make().prepare(byId)
const result = prepared.execute({ id: 1 })
type Prepared = Expect<Equal<Effect.Success<typeof result>, readonly Row[]>>
// @ts-expect-error an exported statement still requires a numeric id
prepared.execute({ id: "1" })
// @ts-expect-error Struct.renameKeys removed the original name
summary.username
// @ts-expect-error the exported group still depends on the specific alias
Sq.Renderer.make().render(Query.select({ profile: details }).pipe(Query.from(profiles)))
// @ts-expect-error nullable fields are not valid presence witnesses
Selection.optional(profiles.bio, { id: profiles.id })

const joined = Query.select({ full: allDetails, partial: optionalProfile({ id: profiles.id }) }).pipe(
  Query.from(authors),
  Query.leftJoin(profiles, same(authors.id, profiles.id)),
  Query.where(matches(authors.username, "a%"))
)
type Reused = Expect<Equal<Query.ResultRow<typeof joined>, {
  readonly full: { readonly id: number; readonly bio: string | null } | null
  readonly partial: { readonly id: number } | null
}>>
// @ts-expect-error incompatible column families remain rejected
same(authors.id, authors.username)
// @ts-expect-error LIKE requires text
matches(authors.id, "1%")
// @ts-expect-error the curried builder requires at least one field
optionalProfile({})

type Diagnostics = Expect<Equal<typeof report.diagnostics, readonly JsonSchema.Diagnostic[]>>
type StrictError = Expect<Equal<Effect.Error<typeof strict>, JsonSchema.JsonSchemaDerivationError>>
const input: Table.InsertOf<typeof lines> = { payload: { quantity: 42 } }
// @ts-expect-error stored JSON spelling is not the application input
const stored: Table.InsertOf<typeof lines> = { payload: { stored_qty: "42" } }
// @ts-expect-error JSON checks retain the PostgreSQL requirement
Sq.Renderer.make().render(Query.createTable(lines))

type Published = Expect<Equal<Effect.Success<typeof publish>, "published">>
type Service = Expect<Equal<Effect.Services<typeof publish>, SqlClient.SqlClient>>
type Failures = Expect<Equal<Effect.Error<typeof publish>, Pg.PostgresDriverError | Pg.Executor.TransactionIsolationError>>
declare const error: Pg.PostgresDriverError
const retryable = conflict(error)
if (retryable) {
  const condition: "serialization_failure" = retryable.condition
  // @ts-expect-error transaction conflicts here are specifically serialization failures
  const duplicate: "unique_violation" = retryable.condition
}

pg.execute(recent)
const bookIds = sql.select({ id: schema.books.author }).pipe(sql.from(schema.books))
const bookId: Query.ResultRow<typeof bookIds>["id"] = 1
// @ts-expect-error Closure preserves foreign column types.
const invalidBookId: Query.ResultRow<typeof bookIds>["id"] = "1"
const allAuthors = sql.select(authors.columns).pipe(sql.from(authors))
// @ts-expect-error A scalar requires at most one row.
sql.scalar(allAuthors)
// @ts-expect-error A project join still needs a link.
allAuthors.pipe(sql.innerJoin(profiles, sql.eq(profiles.id, 1)))
// @ts-expect-error A prebuilt unordered page fails after declaration emission.
pg.execute(allAuthors.pipe(Query.limit(1)))
// @ts-expect-error A transaction retains the configured filter requirement.
transaction(tx => tx.execute(sql.delete(authors)))
mysql(tx => tx.execute(recent))
sqlite(tx => tx.execute(recent))
