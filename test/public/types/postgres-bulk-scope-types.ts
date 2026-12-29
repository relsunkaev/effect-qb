import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { Aggregate, Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const target = Table.make("events", {
  id: Column.int().pipe(Column.primaryKey),
  amount: Column.int(),
  count: Column.int().pipe(Column.generated(Query.literal(1)))
})
const other = Pg.Schema.make("audit").table("events", {
  id: Column.int().pipe(Column.primaryKey),
  amount: Column.int(),
  missing: Column.int()
})
const rows = [{ id: 1, amount: 2 }]
const key = { target: "id" } as const

Pg.Bulk.insert(target, rows, { returning: { id: target.id } })
Pg.Bulk.insert(other, rows.map(r => ({ ...r, missing: 0 })), { returning: { id: other.id } })
// @ts-expect-error same unqualified name, different schema and missing column
Pg.Bulk.insert(target, rows, { returning: { value: other.missing } })
// @ts-expect-error even an identically named and typed column belongs to the other schema
Pg.Bulk.insert(target, rows, { returning: { value: other.amount } })
// @ts-expect-error wrapping a foreign column in another expression must not erase its origin
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(other.amount, 0) } })
// @ts-expect-error EXCLUDED must preserve schema identity
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.excluded(other.amount) } })

const excluded = Query.select({ id: Query.excluded(target.id) })
const missing = Query.select({ amount: Query.excluded(other.missing) })
const predicate = Query.select({ id: Query.literal(1) }).pipe(Query.where(Query.eq(Query.excluded(target.id), 1)))
const row = { id: 1, amount: 22 }
const incomingAmount = { amount: Query.coalesce(Query.scalar(excluded), 0) }
const missingAmount = { amount: Query.coalesce(Query.scalar(missing), 0) }
const foreignAmount = { amount: Query.excluded(other.amount) }
Query.upsert(target, row, "id", incomingAmount)
Query.insert(target, row).pipe(Query.onConflict("id", { update: incomingAmount }))
// @ts-expect-error ordinary upserts also bind EXCLUDED to their actual target
Query.upsert(target, row, "id", foreignAmount)
// @ts-expect-error a scalar SELECT cannot invent an EXCLUDED column
Query.upsert(target, row, "id", missingAmount)
// @ts-expect-error a detached conflict action must match its eventual insert
Query.insert(target, row).pipe(Query.onConflict("id", { update: foreignAmount }))
// @ts-expect-error references in nested conflict updates retain their target identity
Query.insert(target, row).pipe(Query.onConflict("id", { update: missingAmount }))
// @ts-expect-error the action's WHERE predicate has the same EXCLUDED binding
Query.insert(target, row).pipe(Pg.Query.onConflict("id", { update: incomingAmount, where: Query.gt(Query.excluded(other.id), 0) }))
Query.insert(target, row).pipe(Pg.Query.onConflict("id", { update: incomingAmount, where: Query.gt(Query.excluded(target.id), 0) }))
// @ts-expect-error scalar subqueries in RETURNING cannot reference EXCLUDED
Pg.Bulk.insert(target, rows, { returning: { x: Query.scalar(excluded) } })
// @ts-expect-error EXISTS cannot introduce EXCLUDED into RETURNING
Pg.Bulk.upsert(target, rows, { ...key, returning: { x: Query.exists(excluded) } })
// @ts-expect-error nested predicates must also propagate EXCLUDED requirements
Pg.Bulk.insert(target, rows, { returning: { x: Query.exists(predicate) } })
// @ts-expect-error nested update subqueries cannot use a nonexistent EXCLUDED column
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(missing), 0) } })
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(excluded), 0) } })
Pg.Bulk.insert(target, rows, { returning: { x: Query.scalar(Query.select({ id: other.id }).pipe(Query.from(other))) } })

const dest = Table.make("dest", { id: Column.int().pipe(Pg.Column.identityAlways), code: Column.text() })
Stream.make({ code: "x" }).pipe(Stream.run(Pg.Bulk.insertSink(dest)))
Stream.fromIterable(rows).pipe(Stream.run(Pg.Bulk.insertSink(target)))
const ingest = Pg.Bulk.insertStream(target)
ingest(Stream.empty)
declare const typedRows: Stream.Stream<Pg.Bulk.SinkRow<typeof target>, "read", { readonly source: true }>
const streamed = typedRows.pipe(ingest)
const withSource: Effect.Effect<void, Pg.Bulk.InsertSinkError | "read", SqlClient.SqlClient | { readonly source: true }> = streamed
// @ts-expect-error upstream services must still be provided
const missingSource: Effect.Effect<void, Pg.Bulk.InsertSinkError | "read", SqlClient.SqlClient> = streamed
const unknownField = { ...row, typo: "not a column" }
// @ts-expect-error a named row cannot introduce a column absent from the target
ingest(Stream.make(unknownField))
// @ts-expect-error a piped source must retain its own keys through the operator
Stream.make({ ...row, typo: true }).pipe(Pg.Bulk.insertStream(target))
// @ts-expect-error an extra column on just one member of the row union is invalid
Stream.make(row).pipe(Stream.concat(Stream.make(unknownField)), ingest)
// @ts-expect-error a mixed iterable must not hide the final row's extra key
Stream.fromIterable([{ id: 1, amount: 1 }, { id: 2, amount: 2, typo: true }]).pipe(ingest)
declare const optionalExtra: Stream.Stream<typeof row & { readonly typo?: string }>
// @ts-expect-error even an optional unknown column can be supplied at runtime
optionalExtra.pipe(ingest)
const saved = Stream.fromIterable(rows).pipe(Stream.concat(Stream.fail("source" as const)), ingest)
const kept: Effect.Effect<void, Pg.Bulk.InsertSinkError | "source", SqlClient.SqlClient> = saved
// @ts-expect-error the upstream failure remains in the typed error channel
const dropped: Effect.Effect<void, Pg.Bulk.InsertSinkError, SqlClient.SqlClient> = saved
// @ts-expect-error an insert stream requires every mandatory column
Stream.make({ id: 123 }).pipe(ingest)
// @ts-expect-error generated columns cannot be supplied to insertStream
Stream.make({ id: 123, amount: 1, count: 2 }).pipe(ingest)
// @ts-expect-error identity-always columns may not be supplied by a stream
Stream.make({ id: 123, code: "x" }).pipe(Stream.run(Pg.Bulk.insertSink(dest)))
const union = Math.random() > 0.5 ? dest : Table.make("codes", { code: Column.text() })
Stream.make({ code: "x" }).pipe(Stream.run(Pg.Bulk.insertSink(union)))
// @ts-expect-error a generated field on any possible target must be omitted
Stream.make({ id: 123, code: "x" }).pipe(Stream.run(Pg.Bulk.insertSink(union)))
// @ts-expect-error generated columns may not be supplied by a stream
Stream.make({ id: 1, amount: 2, count: 5 }).pipe(Stream.run(Pg.Bulk.insertSink(target)))

const foreign = Query.select({ x: other.missing })
const correlated = Query.select({ x: Query.literal(0) }).pipe(Query.where(Query.gt(other.missing, 0)))
// @ts-expect-error no local binding can supply this correlated column
Pg.Bulk.insert(target, rows, { returning: { x: Query.scalar(foreign) } })
// @ts-expect-error correlated predicates also refer to the insert scope
Pg.Bulk.insert(target, rows, { returning: { x: Query.exists(correlated) } })
// @ts-expect-error conflict updates do not make missing columns available
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(foreign), 0) } })
Pg.Bulk.insert(target, rows, { returning: { x: Query.scalar(foreign.pipe(Query.from(other))) } })

// Binding a same-named table inside a SELECT must not hide a foreign reference.
// @ts-expect-error only audit.events exposes the missing column
Query.select({ v: other.missing }).pipe(Query.from(target))
// @ts-expect-error even the common fields are from different schemas
Query.select({ nested: { id: target.id } }).pipe(Query.from(other))
Query.select({ v: other.missing }).pipe(Query.from(other))
// @ts-expect-error a scalar function cannot hide a misbound column
Query.select({ v: Query.coalesce(other.missing, 0) }).pipe(Query.from(target))
// @ts-expect-error a local WHERE must refer to the actual schema, too
Query.select({ v: Query.literal(1) }).pipe(Query.from(target), Query.where(Query.gt(other.missing, 0)))
const auditRows = Query.select({ v: Query.coalesce(other.missing, 0) }).pipe(
  Query.from(other), Query.where(Query.gt(other.missing, 0))
)
Pg.Bulk.insert(target, rows, { returning: { x: Query.scalar(auditRows) } })
const joined = Query.select({ code: dest.code }).pipe(
  Query.from(dest), Query.leftJoin(target, Query.eq(target.id, dest.id))
)
joined.pipe(Query.where(Query.gt(target.amount, 0)))
// @ts-expect-error a joined table with the same name cannot supply an audit column
joined.pipe(Query.where(Query.gt(other.amount, 0)))

// @ts-expect-error the join predicate compares a column from the wrong schema
Query.innerJoin(target, Query.eq(other.missing, dest.id))
const wrongJoined = Query.select({ v: Query.coalesce(other.missing, 0) }).pipe(
  Query.from(dest), Query.leftJoin(target, Query.eq(target.id, dest.id))
)
const earlyWhere = Query.select({ v: Query.literal(1) }).pipe(
  Query.where(Query.gt(other.missing, 0)), Query.from(target)
)
// @ts-expect-error validate references to tables bound after the selection
Pg.Renderer.make().render(wrongJoined)
// @ts-expect-error a local join cannot hide a foreign reference in a bulk subquery
Pg.Bulk.insert(target, rows, { returning: { x: Query.scalar(wrongJoined) } })
// @ts-expect-error a predicate preceding FROM still requires a matching table
Pg.Bulk.insert(target, rows, { returning: { x: Query.exists(earlyWhere) } })
Pg.Bulk.insert(target, rows, { returning: { x: Query.exists(joined) } })

// The conflict pseudo-table is visible to a subquery unless a local source shadows it.
const shadow = Table.alias(target, "excluded")
const shadowed = Query.select({ amount: Query.excluded(target.amount) }).pipe(Query.from(shadow))
const aliasValue = Query.select({ amount: shadow.amount }).pipe(Query.from(shadow))
const safeAlias = Table.alias(target, "existing")
const visible = Query.select({ amount: Query.excluded(target.amount) }).pipe(Query.from(safeAlias))
// @ts-expect-error the SQL reference would read the local alias, not the incoming row
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(shadowed), 0) } })
const nestedShadow = Query.select({ amount: Query.scalar(excluded) }).pipe(Query.from(shadow))
// @ts-expect-error descendants also see the local alias
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(nestedShadow), 0) } })
const shadowFilter = Query.select({ amount: Query.literal(1) }).pipe(
  Query.from(shadow), Query.where(Query.gt(Query.excluded(target.amount), 0))
)
// @ts-expect-error the local alias hides EXCLUDED in predicates too
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(shadowFilter), 0) } })
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(visible), 0) } })
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(aliasValue), 0) } })
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.coalesce(Query.scalar(aliasValue), Query.excluded(target.amount)) } })

const render = Pg.Renderer.make().render
const hiddenAmount = { amount: Query.coalesce(Query.scalar(shadowed), 0) }
// @ts-expect-error the local source hides the incoming row in an ordinary upsert too
Query.upsert(target, row, "id", hiddenAmount)
// @ts-expect-error a detached conflict action cannot use that shadowed value either
Query.insert(target, row).pipe(Query.onConflict("id", { update: hiddenAmount }))
const hiddenExists = Query.select({ id: Query.literal(1) }).pipe(Query.where(Query.exists(shadowFilter)))
// @ts-expect-error nested action predicates retain the shadowing of EXCLUDED
Query.insert(target, row).pipe(Pg.Query.onConflict("id", { update: incomingAmount, where: Query.exists(hiddenExists) }))
// @ts-expect-error a conditional subquery must have access to EXCLUDED on every branch
Query.upsert(target, row, "id", { amount: Query.coalesce(Query.scalar(Math.random() > 0.5 ? visible : shadowed), 0) })
render(Query.upsert(target, row, "id", { amount: Query.coalesce(Query.scalar(aliasValue), Query.excluded(target.amount)) }))
render(Query.insert(target, row).pipe(Pg.Query.onConflict("id", { update: incomingAmount, where: Query.exists(visible) })))

// A physical insert target named excluded is distinct from a local SELECT binding.
const namedExcluded = Table.make("excluded", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
const namedUpdate = { amount: Query.excluded(namedExcluded.amount) }
render(Query.upsert(namedExcluded, row, "id", namedUpdate))
render(Query.insert(namedExcluded, row).pipe(Query.onConflict("id", { update: namedUpdate })))
Pg.Bulk.upsert(namedExcluded, rows, { ...key, update: namedUpdate, returning: { amount: namedExcluded.amount } })

// @ts-expect-error the left side of ON must match the original FROM
render(Query.select({ id: target.id }).pipe(Query.from(target), Query.innerJoin(dest, Query.eq(other.id, dest.id))))
render(Query.select({ id: target.id }).pipe(Query.from(target), Query.innerJoin(dest, Query.eq(target.id, dest.id))))
// @ts-expect-error GROUP BY cannot use the same field from another schema
render(Query.select({ id: target.id }).pipe(Query.from(target), Query.groupBy(other.id)))
render(Query.select({ id: target.id }).pipe(Query.from(target), Query.groupBy(target.id)))
// @ts-expect-error FILTER also resolves in the aggregate's scope
render(Query.select({ id: Query.count(target.id).pipe(Aggregate.filter(Query.gt(other.id, 0))) }).pipe(Query.from(target)))
render(Query.select({ id: Query.count(target.id).pipe(Aggregate.filter(Query.gt(target.id, 0))) }).pipe(Query.from(target)))
const correlatedId = Query.scalar(Query.select({ id: other.id }))
// @ts-expect-error without a local binding this column must come from the outer FROM
render(Query.select({ id: correlatedId }).pipe(Query.from(target)))
render(Query.select({ id: correlatedId }).pipe(Query.from(other)))
render(Query.select({ id: Query.scalar(Query.select({ id: other.id }).pipe(Query.from(other))) }).pipe(Query.from(target)))

const archive = Table.make("archive", { id: Column.int(), amount: Column.int() })
const renamed = Table.alias(archive, "events")
const archived = Query.select({ amount: archive.amount }).pipe(Query.from(archive))
const projected = Query.as(archived, "events")
const common = Query.with(archived, "events")
// @ts-expect-error the SQL name matches, but the alias points to another physical table
Query.select({ amount: target.amount }).pipe(Query.from(renamed))
// @ts-expect-error a derived alias cannot supply a physical column of the outer target
Query.select({ amount: target.amount }).pipe(Query.from(projected))
// @ts-expect-error a CTE cannot supply the outer target's column either
Query.select({ amount: target.amount }).pipe(Query.from(common))
// @ts-expect-error EXCLUDED also preserves a physical column's original table name
Pg.Bulk.upsert(target, rows, { ...key, update: { amount: Query.excluded(renamed.amount) } })
// @ts-expect-error a joined alias of another table cannot capture the ON predicate
Query.innerJoin(renamed, Query.eq(target.id, dest.id))
// @ts-expect-error the physical table cannot provide an alias column from another table either
Query.innerJoin(target, Query.eq(renamed.id, dest.id))
render(Query.select({ id: dest.id }).pipe(Query.from(dest), Query.innerJoin(renamed, Query.eq(renamed.id, dest.id))))
render(Query.select({ amount: renamed.amount }).pipe(Query.from(renamed)))
render(Query.select({ amount: projected.amount }).pipe(Query.from(projected)))
render(Query.select({ amount: common.amount }).pipe(Query.from(common)))

const foreignGroup = Query.select({ id: Query.literal(1) }).pipe(Query.groupBy(other.amount))
const targetGroup = Query.select({ id: Query.literal(1) }).pipe(Query.groupBy(target.amount))
// @ts-expect-error a grouping expression can correlate only to the actual insert target
Pg.Bulk.insert(target, rows, { returning: { v: Query.scalar(foreignGroup) } })
Pg.Bulk.insert(target, rows, { returning: { v: Query.scalar(targetGroup) } })

const update = { amount: other.amount }
const nestedAmount = Query.select({ amount: other.amount })
// @ts-expect-error an upsert cannot read audit.events as the existing target
Query.upsert(target, row, "id", update)
// @ts-expect-error a detached action also uses the actual insert target
Query.insert(target, row).pipe(Query.onConflict("id", { update }))
// @ts-expect-error the unbound SELECT still depends on audit.events
Query.upsert(target, row, "id", { amount: Query.coalesce(Query.scalar(nestedAmount), 0) })
render(Query.upsert(target, row, "id", { amount: Query.coalesce(Query.scalar(nestedAmount.pipe(Query.from(other))), 0) }))
// @ts-expect-error ON CONFLICT does not change the table visible to RETURNING
render(Query.insert(target, row).pipe(Query.onConflict("id", { update: { amount: 1 } }), Query.returning(update)))
// @ts-expect-error conflict target predicates use the insert binding
Query.insert(target, row).pipe(Pg.Query.onConflict({ columns: "id", where: Query.gt(other.id, 0) }))
// @ts-expect-error the action predicate cannot use a different schema either
Query.insert(target, row).pipe(Pg.Query.onConflict("id", { update: { amount: 1 }, where: Query.gt(other.id, 0) }))
// @ts-expect-error UPDATE assignments cannot capture the wrong schema
Query.update(target, update)
// @ts-expect-error UPDATE predicates see the mutation target
Query.update(target, { amount: 1 }).pipe(Query.where(Query.eq(other.id, 1)))
// @ts-expect-error an UPDATE cannot return a column from another schema
render(Query.update(target, { amount: 1 }).pipe(Query.returning(update)))
// @ts-expect-error DELETE uses the same target binding
render(Query.delete(target).pipe(Query.returning(update)))
render(Query.update(target, { amount: archive.amount }).pipe(Query.from(archive), Query.returning({ amount: target.amount })))
const wrongArchive = Pg.Schema.make("audit").table("archive", { amount: Column.int() })
// @ts-expect-error a later FROM must supply the assignment's actual source
render(Query.update(target, { amount: wrongArchive.amount }).pipe(Query.from(archive)))
// @ts-expect-error RETURNING can use the bound FROM source only
render(Query.update(target, { amount: 1 }).pipe(Query.from(archive), Query.returning({ amount: wrongArchive.amount })))
render(Query.update(target, { amount: archive.amount }).pipe(Query.from(archive), Query.returning({ amount: archive.amount })))

const byAmount = Table.make("by_amount", { id: Column.int(), amount: Column.int().pipe(Column.primaryKey) })
const either = Math.random() > 0.5 ? target : byAmount
// @ts-expect-error only one possible target has a unique id
Query.upsert(either, row, "id")
// @ts-expect-error the insert must also have a valid arbiter on every branch
Query.insert(either, row).pipe(Query.onConflict("id"))
// @ts-expect-error every possible choice of conflict columns must be unique
Query.insert(target, row).pipe(Query.onConflict(Math.random() > 0.5 ? "id" : "amount"))
const byId = Table.make("by_id", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
const bothById = Math.random() > 0.5 ? target : byId
render(Query.upsert(bothById, row, "id"))
render(Query.insert(bothById, row).pipe(Query.onConflict("id")))

const deferred = Table.make("orders", {
  id: Column.int().pipe(Pg.Column.unique.options({ name: "ordersKey", deferrable: true })),
  amount: Column.int().pipe(Pg.Column.unique.options({ name: "amountKey" }))
})
// @ts-expect-error a declared deferrable constraint cannot arbitrate a conflict by name
Query.insert(deferred, row).pipe(Pg.Query.onConflict({ constraint: "ordersKey" }))
// @ts-expect-error any possible declared deferrable constraint makes this unsafe
Query.insert(deferred, row).pipe(Pg.Query.onConflict({ constraint: Math.random() > 0.5 ? "ordersKey" : "amountKey" }))
declare const externalName: string
Query.insert(deferred, row).pipe(Pg.Query.onConflict({ constraint: "amountKey" }))
Query.insert(deferred, row).pipe(Pg.Query.onConflict({ constraint: "external_key" }))
Query.insert(deferred, row).pipe(Pg.Query.onConflict({ constraint: externalName }))

// A reused name cannot add columns to an unrelated projection.
const incomingIds = Query.select({ id: Query.literal(1) }).pipe(Query.as("incoming_ids"))
const incomingFull = Query.select({ id: Query.literal(1), amount: Query.literal(42) }).pipe(Query.as("incoming_ids"))
const sourceOn = Query.eq(target.id, incomingIds.id)
const useAmount = { whenMatched: { update: { amount: incomingFull.amount } } }
Pg.Compiler.compile(Query.merge(target, incomingFull, Query.eq(target.id, incomingFull.id), useAmount))
// @ts-expect-error MERGE USING projects only id
Pg.Compiler.compile(Query.merge(target, incomingIds, sourceOn, useAmount))
// @ts-expect-error check the nested SELECT before it becomes a scalar RETURNING field
Query.select({ amount: incomingFull.amount }).pipe(Query.from(incomingIds))
const nestedDetails = Query.select({ detail: { amount: Query.literal(42) } }).pipe(Query.with("incoming_ids"))
const nestedIncomingAmount = Query.select({ amount: nestedDetails.detail.amount }).pipe(Query.from(nestedDetails))
Pg.Compiler.compile(nestedIncomingAmount)
// @ts-expect-error the name of the nested leaf is detail__amount, not amount
Query.select({ amount: incomingFull.amount }).pipe(Query.from(nestedDetails))
const fromValues = Query.values([{ id: 1 }]).pipe(Query.as("incoming_ids"))
// @ts-expect-error the VALUES source has no amount column either
Pg.Compiler.compile(Query.merge(target, fromValues, Query.eq(target.id, fromValues.id), useAmount))
const incomingText = Query.select({ id: Query.literal(1), amount: Query.literal("bad") }).pipe(Query.as("incoming_ids"))
// @ts-expect-error a matching alias and field name do not make a text source numeric
Pg.Compiler.compile(Query.merge(target, incomingText, Query.eq(target.id, incomingText.id), useAmount))
const reused = Query.select({ amount: Query.literal(999) }).pipe(Query.as("incoming_ids"))
const separate = Query.select({ amount: Query.literal(999) }).pipe(Query.as("inner_amount"))
const correlatedAmount = Query.select({ amount: incomingFull.amount })
// @ts-expect-error this local binding shadows a different literal from the outer SELECT
correlatedAmount.pipe(Query.from(reused))
const correlatedWrite = Query.coalesce(Query.scalar(correlatedAmount.pipe(Query.from(separate))), 0)
Pg.Compiler.compile(Query.merge(target, incomingFull, Query.eq(target.id, incomingFull.id), {
  whenMatched: { update: { amount: correlatedWrite } }
}))
