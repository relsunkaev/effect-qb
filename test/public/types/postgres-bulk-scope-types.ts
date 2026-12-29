import * as Stream from "effect/Stream"
import { Column, Query, Table } from "effect-qb"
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
