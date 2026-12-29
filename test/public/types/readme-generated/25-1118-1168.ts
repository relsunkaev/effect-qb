// Generated from README.md.
// Do not edit directly; update README.md and rerun `bun run generate:readme-types`.
// Code fences: 1118-1168

// README.md:1118-1168
import { Effect } from "effect"
import { Column, Query, Table } from "effect-qb"
import * as Errors from "effect-qb/errors"
import * as Pg from "effect-qb/postgres"

const memberships = Table.make("memberships", {
  id: Column.text().pipe(Column.primaryKey),
  role: Column.text()
})

const auditLogs = Table.make("audit_logs", {
  id: Column.text().pipe(Column.primaryKey),
  membershipId: Column.text(),
  note: Column.text()
})

const executor = Pg.Executor.make()

const insertMembership = Query.insert(memberships, {
  id: "membership-1",
  role: "admin"
})

const updateAuditLog = Query.update(auditLogs, {
  note: "membership written"
}).pipe(
  Query.where(Query.eq(auditLogs.membershipId, "membership-1"))
)

const readMembership = Query.select({
  id: memberships.id,
  role: memberships.role
}).pipe(
  Query.from(memberships),
  Query.where(Query.eq(memberships.id, "membership-1"))
)

const writeAuditLog = executor.execute(updateAuditLog).pipe(Pg.Executor.withTransaction)
const writeMembership = Effect.gen(function* () {
  yield* executor.execute(insertMembership)
  yield* writeAuditLog // nested transaction uses a savepoint
  return yield* executor.execute(readMembership)
}).pipe(
  Pg.Executor.withNormalizedTransaction({ isolationLevel: "serializable" }),
  Effect.retry({
    times: 3,
    while: Errors.isSerializationFailure
  })
)

export {};
