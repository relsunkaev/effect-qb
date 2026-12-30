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

const company = Pg.Schema.make("company")
const schemaTable = company.table("memberships", fields)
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

const row = { orgId: "org", userId: "user", role: "editor" }

// Schema options infer the same table and constraint tuples in every position.
const scoped = company.table("memberships", fields,
  Index.make(t => t.note),
  ForeignKey.make(t => t.orgId, () => organizations.id),
  PrimaryKey.make(t => [t.orgId, t.userId], PrimaryKey.named("membership_pk")),
  Unique.make(t => [t.orgId, t.role]),
  localCheck
)
const scopedPipe = schemaTable.pipe(
  Index.make(t => t.note),
  ForeignKey.make(t => t.orgId, () => organizations.id),
  PrimaryKey.make(t => [t.orgId, t.userId], PrimaryKey.named("membership_pk")),
  Unique.make(t => [t.orgId, t.role]),
  localCheck
)
type _ScopedOptionsMatchPipe = Assert<IsExact<typeof scoped, typeof scopedPipe>>
const scopedChange: Table.UpdateOf<typeof scoped> = { role: "guest", note: null }
// @ts-expect-error the named key still protects both columns
const scopedKey: Table.UpdateOf<typeof scoped> = { userId: "new" }
Query.upsert(scoped, row, ["orgId", "userId"])
Query.upsert(scoped, row, ["role", "orgId"])
// @ts-expect-error a partial unique tuple is not an arbiter
Query.upsert(scoped, row, "role")
Pg.Renderer.make().render(Query.createTable(scoped))
// @ts-expect-error the last option still requires PostgreSQL
Sq.Renderer.make().render(Query.createTable(scoped))

const indexes = [Index.make((t: typeof schemaTable) => t.note), Index.make((t: typeof schemaTable) => t.role)] as const
const lateKey = company.table("memberships", fields, ...indexes, ...indexes, ...indexes, ...indexes,
  Check.make("non_empty", t => Query.neq(t.role, "")), PrimaryKey.make(t => t.userId))
Query.upsert(lateKey, row, "userId")
// @ts-expect-error keys after a spread are still excluded from updates
const lateChange: Table.UpdateOf<typeof lateKey> = { userId: "new" }

const dynamicIndexes = [...indexes]
const namedKey = PrimaryKey.named("membership_pk")
const afterSpread = company.table("memberships", fields, ...dynamicIndexes, PrimaryKey.make(t => t.userId, namedKey))
Query.upsert(afterSpread, row, "userId")
// @ts-expect-error the known key after a variable-length array is still read-only
const spreadChange: Table.UpdateOf<typeof afterSpread> = { userId: "new" }
// @ts-expect-error two variable-length spreads hide the key inside an array of possible options
company.table("memberships", fields, ...dynamicIndexes, PrimaryKey.make(t => t.userId, namedKey), ...dynamicIndexes)
// @ts-expect-error variable-length spreads cannot bypass column validation
company.table("memberships", fields, ...dynamicIndexes, Table.option({ kind: "unique", columns: ["missing"] }))

// A conditional spread is a union of complete tuples. In either order, the
// named key is present and its selector sees the original table.
declare const includeIndex: boolean
const optionalIndex = includeIndex ? [indexes[0]] as const : [] as const
const afterOptional = company.table("memberships", fields, ...optionalIndex, PrimaryKey.make(t => t.userId, namedKey))
const beforeOptional = company.table("memberships", fields, PrimaryKey.make(t => t.userId, namedKey), ...optionalIndex)
const pipedOptional = schemaTable.pipe(...optionalIndex, PrimaryKey.make(t => t.userId, namedKey))
type _SameKeyBeforeOrAfter = Assert<IsExact<typeof afterOptional, typeof beforeOptional>>
type _ConditionalPipeMatchesDirect = Assert<IsExact<typeof afterOptional, typeof pipedOptional>>
const optionalPatch: Table.UpdateOf<typeof afterOptional> = { note: null, role: "guest" }
Query.upsert(afterOptional, row, "userId")
Query.upsert(pipedOptional, row, "userId")
// @ts-expect-error the key is read-only in both branches
const optionalKeyPatch: Table.UpdateOf<typeof afterOptional> = { userId: "new" }
// @ts-expect-error a spread cannot hide a nullable composite key member
company.table("memberships", fields, ...optionalIndex, PrimaryKey.make(t => [t.orgId, t.note], namedKey))
// @ts-expect-error the selector after a spread must know the actual fields
schemaTable.pipe(...optionalIndex, Unique.make(t => t.missing))
const invalidIndexes = includeIndex ? [Table.option({ kind: "index", columns: ["missing"] })] as const : [] as const
// @ts-expect-error the longer branch also needs valid column names
company.table("memberships", fields, ...invalidIndexes, PrimaryKey.make(t => t.userId, namedKey))

const byRole = Unique.make((t: typeof schemaTable) => t.role)
const conditional = company.table("memberships", fields,
  Index.make(t => t.note),
  ...(includeIndex ? [indexes[0]] as const : [byRole, localCheck] as const),
  PrimaryKey.make(t => [t.orgId, t.userId], namedKey)
)
Query.upsert(conditional, row, ["orgId", "userId"])
// @ts-expect-error only one branch guarantees a unique role
Query.upsert(conditional, row, "role")
// @ts-expect-error one branch requires PostgreSQL
Sq.Renderer.make().render(Query.createTable(conditional))

const maybeUnique = schemaTable.pipe(...(includeIndex ? [byRole] as const : [] as const))
const chainedOptional = maybeUnique.pipe(...optionalIndex, PrimaryKey.make(t => t.userId, namedKey))
Query.upsert(chainedOptional, row, "userId")
// @ts-expect-error another pipe does not turn an optional unique constraint into a guaranteed one
Query.upsert(chainedOptional, row, "role")
// @ts-expect-error the second conditional spread still checks nullability
maybeUnique.pipe(...optionalIndex, PrimaryKey.make(t => t.note, namedKey))
const optionalCheck = schemaTable.pipe(...(includeIndex ? [localCheck] as const : [] as const))
// @ts-expect-error a later pipe cannot erase a possible PostgreSQL requirement
Sq.Renderer.make().render(Query.createTable(optionalCheck.pipe(Index.make(t => t.note))))
const either = schemaTable.pipe(includeIndex ? byRole : indexes[0], Index.make(t => t.userId))
// @ts-expect-error an inline conditional option also preserves both branches
Query.upsert(either, row, "role")
const byUser = PrimaryKey.make((t: typeof schemaTable) => t.userId, namedKey)
const maybeKey = schemaTable.pipe(...(includeIndex ? [byUser] as const : [] as const)).pipe(Index.make(t => t.note))
// @ts-expect-error an optional primary key is not a guaranteed conflict target
Query.upsert(maybeKey, row, "userId")
// @ts-expect-error the column may be a primary key, so writes must protect it
const maybeKeyChange: Table.UpdateOf<typeof maybeKey> = { userId: "new" }

// @ts-expect-error named composite keys cannot include a nullable column
company.table("memberships", fields, ...indexes, PrimaryKey.make(t => [t.orgId, t.note], PrimaryKey.named("bad_pk")))
// @ts-expect-error raw key options cannot bypass nullability checks
company.table("memberships", fields, ...indexes, Table.option({ kind: "primaryKey", columns: ["note"] }))
// @ts-expect-error the third selector sees only local fields
company.table("memberships", fields, Index.make(t => t.note), Index.make(t => t.role), Unique.make(t => t.missing))
// @ts-expect-error a captured index must belong to this table
company.table("memberships", fields, ...indexes, Index.make(() => organizations.id))
// @ts-expect-error check predicates see the local table
company.table("memberships", fields, ...indexes, Check.make("bad", t => Query.isNotNull(t.missing)))
company.table("memberships", fields, ...indexes,
  ForeignKey.make(t => [t.orgId, t.userId], () => [scoped.orgId, scoped.userId]))
// @ts-expect-error a foreign key cannot refer to a missing local column
company.table("memberships", fields, ...indexes, ForeignKey.make(t => t.missing, () => organizations.id))
// @ts-expect-error both sides of a composite foreign key must have the same length
company.table("memberships", fields, ...indexes, ForeignKey.make(t => [t.orgId, t.userId], () => organizations.id))
declare const composite: boolean
// @ts-expect-error every possible local selection must match the target arity
schemaTable.pipe(ForeignKey.make(t => composite ? [t.orgId, t.userId] as const : t.orgId, () => organizations.id))
// @ts-expect-error the local column is checked in table pipes too
schemaTable.pipe(ForeignKey.make(t => t.missing, () => organizations.id))

// Reference identity comes from the physical table and its schema, even
// when different aliases expose exactly the same column names.
const current = company.table("current_members", fields)
const former = company.table("former_members", fields)
const archive = Pg.Schema.make("archive").table("current_members", fields)
const member = Table.alias(current, "member")
const oldMember = Table.alias(former, "member")
const pair = [schemaTable.orgId, schemaTable.userId] as const
ForeignKey.make(schemaTable, pair, () => [member.orgId, current.userId])
// @ts-expect-error a spread before a foreign key cannot hide mixed target tables
company.table("memberships", fields, ...optionalIndex, ForeignKey.make(t => [t.orgId, t.userId], () => [current.orgId, former.userId]))
schemaTable.pipe(ForeignKey.make(t => [t.orgId, t.userId], () =>
  composite ? [current.orgId, current.userId] as const : [former.orgId, former.userId] as const))
// @ts-expect-error the target tuple mixes two tables
schemaTable.pipe(ForeignKey.make(t => [t.orgId, t.userId], () => [current.orgId, former.userId]))
// @ts-expect-error the data-first overload checks the schema too
ForeignKey.make(schemaTable, pair, () => [current.orgId, archive.userId])
// @ts-expect-error equal aliases cannot hide different base tables
Table.foreignKey(schemaTable, t => [t.orgId, t.userId], () => [member.orgId, oldMember.userId])
// @ts-expect-error detached options validate the target before any modifier is applied
ForeignKey.make(t => [t.orgId, t.userId], () => [current.orgId, former.userId]).pipe(ForeignKey.onDelete("cascade"))
// @ts-expect-error a conditional member can come from the wrong table
ForeignKey.make(schemaTable, pair, () => [current.orgId, composite ? current.userId : former.userId])
const mixedTarget = composite ? [current.orgId, current.userId] as const : [current.orgId, former.userId] as const
// @ts-expect-error every possible target tuple must belong to one table
ForeignKey.make(schemaTable, pair, () => mixedTarget)
// @ts-expect-error explicit local types cannot erase the target's table identity
ForeignKey.make<typeof schemaTable, typeof pair>(t => [t.orgId, t.userId], () => [current.orgId, former.userId])
// @ts-expect-error specifying just the table cannot bypass target validation either
ForeignKey.make<typeof schemaTable>(t => [t.orgId, t.userId] as const, () => [current.orgId, former.userId])

class Current extends Table.Class<Current>("current")(fields) {}
class Former extends Table.Class<Former>("former")(fields) {}
class Exact extends Table.Class<Exact, "company", "current">("current", "company")(fields) {}
ForeignKey.make(schemaTable, schemaTable.orgId, () => Current.orgId)
ForeignKey.make(schemaTable, pair, () => [Exact.orgId, Exact.userId])
// @ts-expect-error widened class names cannot prove ownership of a composite reference
ForeignKey.make(schemaTable, pair, () => [Current.orgId, Former.userId])

// The conflict target must retain the whole tuple, including in a multi-option pipe.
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
