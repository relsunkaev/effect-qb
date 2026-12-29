import { Check, Column, ForeignKey, Index, PrimaryKey, Query, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

type Assert<T extends true> = T
type IsExact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
    ? (<T>() => T extends B ? 1 : 2) extends (<T>() => T extends A ? 1 : 2)
      ? true
      : false
    : false

const organizations = Table.make("organizations", {
  id: Column.uuid().pipe(Column.primaryKey)
})

const fields = {
  orgId: Column.uuid(),
  userId: Column.uuid(),
  role: Column.text(),
  note: Column.text().pipe(Column.nullable)
}

// Several options in one pipe call, as the README declares tables.
const membershipsBase = Table.make("memberships", fields).pipe(
  Check.make("memberships_role_check", (table) => Query.neq(table.role, ""))
)
const memberships = membershipsBase.pipe(
  ForeignKey.make((table) => table.orgId, () => organizations.id),
  PrimaryKey.make((table) => [table.orgId, table.userId]),
  Unique.make((table) => [table.orgId, table.role]),
  Index.make((table) => table.userId)
)

// The same options, one per pipe call.
const chainedMemberships = membershipsBase
  .pipe(ForeignKey.make((table) => table.orgId, () => organizations.id))
  .pipe(PrimaryKey.make((table) => [table.orgId, table.userId]))
  .pipe(Unique.make((table) => [table.orgId, table.role]))
  .pipe(Index.make((table) => table.userId))

// One pipe call with several options types the same as one call per option.
type _MultiOptionPipeMatchesChainedPipe = Assert<IsExact<typeof memberships, typeof chainedMemberships>>

const schemaTable = Pg.Schema.make("company").table("memberships", fields)
const localCheck = Check.make("local", Query.literal(true)).pipe(Pg.Check.noInherit)
const checked = schemaTable.pipe(localCheck, Index.make(t => t.role))
const chained = schemaTable.pipe(localCheck).pipe(Index.make(t => t.role))
type _SameCheckRequirements = Assert<IsExact<typeof checked, typeof chained>>
Pg.Renderer.make().render(Query.createTable(checked))
// @ts-expect-error a second option cannot erase the PostgreSQL-only check
Sq.Renderer.make().render(Query.createTable(checked))
Sq.Renderer.make().render(Query.select({ role: checked.role }).pipe(Query.from(checked)))

// Columns stay bound to the table instead of widening to `BoundColumn<any, ...> | undefined`.
const roleColumn: typeof chainedMemberships.role = memberships.role
type _RowKeepsColumns = Assert<IsExact<
  Query.ResultRow<typeof readMemberships>,
  { readonly orgId: string; readonly role: string }
>>
const readMemberships = Query.select({ orgId: memberships.orgId, role: memberships.role }).pipe(
  Query.from(memberships)
)

// Dialect modifiers keep working in any position.
const postgresMemberships = Table.make("memberships", fields).pipe(
  PrimaryKey.make((table) => [table.orgId, table.userId]),
  Index.make((table) => table.role).pipe(Index.named("memberships_role_idx"), Pg.Index.using("btree"))
)
const postgresRole: typeof chainedMemberships.role = postgresMemberships.role

// Every arity up to nine options types the same as chaining them.
const nine = Table.make("memberships", fields).pipe(
  Index.make((table) => table.orgId).pipe(Index.named("i1")),
  Index.make((table) => table.userId).pipe(Index.named("i2")),
  Index.make((table) => table.role).pipe(Index.named("i3")),
  Index.make((table) => table.note).pipe(Index.named("i4")),
  Index.make((table) => table.orgId).pipe(Index.named("i5")),
  Index.make((table) => table.userId).pipe(Index.named("i6")),
  Index.make((table) => table.role).pipe(Index.named("i7")),
  Index.make((table) => table.note).pipe(Index.named("i8")),
  PrimaryKey.make((table) => table.userId)
)
const chainedNine = Table.make("memberships", fields)
  .pipe(Index.make((table) => table.orgId).pipe(Index.named("i1")))
  .pipe(Index.make((table) => table.userId).pipe(Index.named("i2")))
  .pipe(Index.make((table) => table.role).pipe(Index.named("i3")))
  .pipe(Index.make((table) => table.note).pipe(Index.named("i4")))
  .pipe(Index.make((table) => table.orgId).pipe(Index.named("i5")))
  .pipe(Index.make((table) => table.userId).pipe(Index.named("i6")))
  .pipe(Index.make((table) => table.role).pipe(Index.named("i7")))
  .pipe(Index.make((table) => table.note).pipe(Index.named("i8")))
  .pipe(PrimaryKey.make((table) => table.userId))
type _NineOptionsMatchChained = Assert<IsExact<typeof nine, typeof chainedNine>>

// The conflict target must retain the whole tuple, including in a multi-option pipe.
const row = { orgId: "org", userId: "user", role: "editor" }
Query.upsert(memberships, row, ["orgId", "role"])
Query.upsert(chainedMemberships, row, ["role", "orgId"])
const uniqueRole = membershipsBase.pipe(Unique.make(t => t.role))
Query.upsert(uniqueRole, row, "role")
// @ts-expect-error a partial combination is not the unique constraint
Query.upsert(memberships, row, "role")
declare const ambiguous: "role" | "orgId"
// @ts-expect-error both elements might be role
Query.upsert(memberships, row, [ambiguous, "role"])
// @ts-expect-error a repeated column is not a second key
Query.upsert(uniqueRole, row, ["role", "role"])

const named = membershipsBase.pipe(Unique.make((t: typeof membershipsBase) => [t.role, t.userId] as const).pipe(Unique.named("role_user")))
const indexed = membershipsBase.pipe(Index.make((t: typeof membershipsBase) => [t.role, t.userId] as const).pipe(Pg.Index.uniqueIndex))
Query.upsert(named, row, ["role", "userId"])
Query.upsert(indexed, row, ["role", "userId"])

const deferred = Table.make("deferred", {
  id: Column.int().pipe(Pg.Column.unique.options({ deferrable: true })),
  code: Column.text()
})
const deferredKey = deferred.pipe(Unique.make((t: typeof deferred) => t.code).pipe(Pg.Unique.deferrable))
// @ts-expect-error PostgreSQL cannot use deferrable constraints for ON CONFLICT
Query.upsert(deferred, { id: 1, code: "a" }, "id")
// @ts-expect-error table-level deferrable constraints cannot be used either
Query.upsert(deferredKey, { id: 1, code: "a" }, "code")
