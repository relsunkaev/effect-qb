import { pipe } from "effect/Function"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"
import { Column, Projection, Query, Selection, Statement, Table, Type } from "effect-qb"
import { optional } from "effect-qb/selection"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const authors = Table.make("authors", { id: Column.int(), username: Column.text(), note: Column.text() })
const author = Table.alias(authors, "author")
const profiles = Table.make("profiles", {
  id: Column.int(), authorId: Column.int(),
  bio: Column.text().pipe(Column.nullable),
  data: Column.json(Schema.Struct({ quantity: Schema.NumberFromString }))
})
const profile = Table.alias(profiles, "profile")
const link = Query.eq(author.id, profile.authorId)
const summary = pipe(author.columns, Struct.pick(["id", "username"]), Struct.renameKeys({ username: "handle" }))
const details = pipe(profile.columns, Struct.omit(["authorId"]), Selection.optional(profile.id))
const query = Query.select({ author: summary, profile: details, stillNullable: profile.id }).pipe(
  Query.from(author), Query.leftJoin(profile, link)
)
type Details = { readonly id: number; readonly bio: string | null; readonly data: { readonly quantity: number } }
type Expected = {
  readonly author: { readonly id: number; readonly handle: string }
  readonly profile: Details | null
  readonly stillNullable: number | null
}
type Row = Query.ResultRow<typeof query>
type Matches = Expect<Equal<Row, Expected>>
const projected = Projection.compile(query)
type MatchesSchema = Expect<Equal<typeof projected.schema.Type, Expected>>
type MatchesDecoder = Expect<Equal<ReturnType<typeof projected.decode>, Expected>>
type MatchesRuntime = Expect<Equal<Query.RuntimeResultRow<typeof query>, Expected>>
const byAuthor = Statement.make({ id: author.id }, ({ id }) => query.pipe(Query.where(Query.eq(author.id, id))))
type MatchesStatement = Expect<Equal<Query.ResultRow<typeof byAuthor.plan>, Expected>>
const withoutKey = Query.select({
  item: optional(profile.id, { bio: profile.bio, owner: author.id })
}).pipe(Query.from(author), Query.leftJoin(profile, link))
type WithoutKey = Expect<Equal<Query.ResultRow<typeof withoutKey>, {
  readonly item: { readonly bio: string | null; readonly owner: number } | null
}>>
const present = query.pipe(Query.where(Query.isNotNull(profile.id)))
const missing = query.pipe(Query.where(Query.isNull(profile.id)))
type Present = Expect<Equal<Query.ResultRow<typeof present>["profile"], Details>>
type Missing = Expect<Equal<Query.ResultRow<typeof missing>["profile"], null>>
const required = Query.select({ profile: details }).pipe(Query.from(profile))
type Required = Expect<Equal<Query.ResultRow<typeof required>["profile"], Details>>
const nested = Query.select({
  profile: optional(profile.id, { id: profile.id, child: optional(profiles.id, { id: profiles.id }) })
}).pipe(
  Query.from(author), Query.leftJoin(profile, link),
  Query.leftJoin(profiles, Query.eq(profiles.id, profile.id))
)
type Nested = Expect<Equal<Query.ResultRow<typeof nested>, {
  readonly profile: { readonly id: number; readonly child: { readonly id: number } | null } | null
}>>
const derived = Query.as(query, "derived")
const derivedRow = Query.select({ id: derived.profile.id, data: derived.profile.data }).pipe(Query.from(derived))
type Raw = Expect<Equal<Query.ResultRow<typeof derivedRow>, {
  readonly id: number | null; readonly data: { readonly quantity: number } | null
}>>
// @ts-expect-error the presence bit isn't a public derived column
derived.profile.$present
const outside = Query.select({ item: optional(profile.id, { author: author.id }) }).pipe(Query.from(author))
// @ts-expect-error the hidden presence test still requires its source
Pg.Renderer.make().render(outside)
// @ts-expect-error a declared nullable value cannot establish that a row is absent
optional(profile.bio, { id: profile.id })
// @ts-expect-error this would remain non-null with or without a joined row
optional(Query.isNotNull(profile.id), { id: profile.id })
// @ts-expect-error a column definition needs a source
optional(Column.int(), { id: profile.id })
// @ts-expect-error unqualified SQL column names cannot identify a joined source
optional(Query.column("id", Type.int()), { id: profile.id })
// @ts-expect-error an empty group has no fields
optional(profile.id, {})
// @ts-expect-error a scalar cannot replace the group
optional(profile.id, profile.id)
// @ts-expect-error presence is reserved within optional groups
optional(profile.id, { $present: profile.bio })
// @ts-expect-error the entire row cannot be an optional selection
Query.select(details)
// @ts-expect-error the group must be checked for absence
const unchecked: number = ({} as Row).profile.id
// @ts-expect-error the nullable field stays nullable inside the present branch
const forced: string = ({} as Row).profile!.bio
// @ts-expect-error labels are renamed before selection
summary.username
// @ts-expect-error unknown column
Struct.pick(profile.columns, ["unknown"])
const pgOnly = Table.make("pg_only", { id: Pg.Column.int2() })
const dialectBound = Query.select({ value: optional(pgOnly.id, { id: author.id }) }).pipe(
  Query.from(author), Query.leftJoin(pgOnly, Query.eq(author.id, pgOnly.id))
)
// @ts-expect-error the presence predicate participates in dialect checks
My.Renderer.make().render(dialectBound)

const counts = Query.select({
  profile: optional(profile.id, { total: Query.count(author.id) })
}).pipe(Query.from(author), Query.leftJoin(profile, link))
// @ts-expect-error the presence witness must be grouped
Pg.Renderer.make().render(counts)
Pg.Renderer.make().render(counts.pipe(Query.groupBy(profile.id)))
const colliding = optional(profile.id, { key: Query.as(profile.id, "profile__$present") })
// @ts-expect-error aliases must not shadow the SQL presence bit
Query.select({ profile: colliding })

const view = Pg.View.make("author_profiles", query)
const viewRead = Query.select({ profileId: view.profile.id, bio: view.profile.bio }).pipe(Query.from(view))
type ViewProjection = Expect<Equal<Query.ResultRow<typeof viewRead>, {
  readonly profileId: number | null; readonly bio: string | null
}>>
// @ts-expect-error views expose the selected SQL fields only
view.profile.$present

Pg.Renderer.make().render(counts.pipe(Query.groupBy(Query.isNotNull(profile.id))))
const groupingByBit = Query.select({
  profile: optional(profile.id, { id: profile.id, total: Query.count(author.id) })
}).pipe(Query.from(author), Query.leftJoin(profile, link), Query.groupBy(Query.isNotNull(profile.id)))
// @ts-expect-error grouping by presence does not group the selected ID
Pg.Renderer.make().render(groupingByBit)

declare const include: boolean
// @ts-expect-error an optional group must select a field even when the flag is false
optional(profile.id, { ...Query.includeIf(include, { id: profile.id }) })

Query.withRecursive(query, "recursive", self => {
  const selected = Query.select({ id: self.profile.id }).pipe(Query.from(self))
  type RecursiveRead = Expect<Equal<Query.ResultRow<typeof selected>, { readonly id: number | null }>>
  // @ts-expect-error a recursive reference can still be SQL NULL
  optional(self.profile.id, { id: self.profile.id })
  return query
})
