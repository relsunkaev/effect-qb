import { Column, Query, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import type { Engine } from "../conformance/scenarios.js"
import { invalidMysqlWrites, writeScenarios as writes } from "../conformance/writes.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
type Cases = typeof writes
type ExpectedDialects<K extends keyof Cases> = {
  [D in Engine]: Cases[K]["supported"][D] extends true ? D : never
}[Engine]

// Mutations without RETURNING have no projected columns. The live tests
// check the resulting database contents independently of the returned rows.
type Matches = {
  [K in keyof Cases]:
    Equal<Query.DialectsOf<Cases[K]["plan"]>, ExpectedDialects<K>> extends false ? `${K} dialects` :
    Equal<Query.RequirementsOf<Cases[K]["plan"]>, Cases[K]["requirements"][number]> extends false ? `${K} requirements` :
    Equal<Query.ResultRow<Cases[K]["plan"]>, {}> extends false ? `${K} result` : true
}
type Matrix = Assert<Matches[keyof Matches]>

const postgres = Pg.Executor.make()
const mysql = My.Executor.make()
const sqlite = Sq.Executor.make()
postgres.execute(writes.merge.plan)
postgres.prepare(writes.conflictConstraint.plan)
Pg.Compiler.compile(writes.truncateOptions.plan)
mysql.execute(writes.truncate.plan)
mysql.prepare(writes.multiDelete.plan)
My.Compiler.compile(writes.multiUpdate.plan)
mysql.prepare(writes.mysqlMutationOrder.plan)
mysql.execute(writes.mysqlMutationModifier.plan)
mysql.execute(writes.mysqlMutationLimit.plan)
sqlite.prepare(writes.conflictWhere.plan)
sqlite.execute(writes.joinedUpdate.plan)
mysql.execute(writes.joinedDelete.plan)
sqlite.execute(writes.insertConflict.plan)

// @ts-expect-error MERGE requires PostgreSQL
mysql.execute(writes.merge.plan)
// @ts-expect-error MySQL cannot truncate with RESTART IDENTITY
mysql.prepare(writes.truncateOptions.plan)
// @ts-expect-error SQLite does not implement TRUNCATE
Sq.Compiler.compile(writes.truncate.plan)
// @ts-expect-error SQLite cannot target a named constraint
sqlite.prepare(writes.conflictConstraint.plan)
// @ts-expect-error MySQL cannot filter a conflict action
mysql.execute(writes.conflictWhere.plan)
// @ts-expect-error SQLite supports joined updates but not joined deletes
sqlite.execute(writes.joinedDelete.plan)
// @ts-expect-error A multi-table UPDATE requires MySQL
Pg.Renderer.make().render(writes.multiUpdate.plan)
// @ts-expect-error A multi-table DELETE requires MySQL
postgres.prepare(writes.multiDelete.plan)
// @ts-expect-error UPDATE IGNORE is specific to MySQL
postgres.execute(writes.mysqlMutationModifier.plan)
// @ts-expect-error Ordered mutations require MySQL
sqlite.prepare(writes.mysqlMutationOrder.plan)
// @ts-expect-error Limited mutations require MySQL
Pg.Compiler.compile(writes.mysqlMutationLimit.plan)

type InvalidWrites = typeof invalidMysqlWrites
type InvalidDialects = Assert<Equal<Query.DialectsOf<InvalidWrites[keyof InvalidWrites]>, never>>
// A union of valid plans does not mean both clauses occur in the same statement.
type Alternatives = typeof writes.joinedUpdate.plan | typeof writes.mysqlMutationOrder.plan
type ValidDialects = Assert<Equal<Query.DialectsOf<Alternatives>, "mysql">>
// @ts-expect-error Joined updates cannot use ORDER BY
mysql.execute(invalidMysqlWrites.joinedOrder)
// @ts-expect-error Joined deletes cannot use LIMIT
mysql.prepare(invalidMysqlWrites.joinedLimit)
// @ts-expect-error A join added later has the same restriction
My.Compiler.compile(invalidMysqlWrites.orderThenJoin)
// @ts-expect-error A limit added first still excludes joined deletes
My.Renderer.make().render(invalidMysqlWrites.limitThenJoin)
// @ts-expect-error ORDER BY requires a single table
mysql.prepare(invalidMysqlWrites.multiOrder)
// @ts-expect-error LIMIT requires a single table
mysql.execute(invalidMysqlWrites.multiLimit)
// @ts-expect-error Extra UPDATE FROM sources also count as tables
mysql.execute(invalidMysqlWrites.fromLimit)

// A reusable action is checked against the actual target when the pipe applies it.
const ledger = Table.make("ledger", {
  id: Column.int().pipe(Column.primaryKey),
  amount: Column.int(),
  doubled: Column.int().pipe(Column.generated(Query.literal(2)))
})
const copy = Table.make("copy", { id: Column.int(), amount: Column.int() })
const values = { id: 1, amount: 2 }
const row = Query.insert(ledger, values)
const update = { amount: 3, doubled: 6 }
const legal = { amount: 3 }
const onId = Query.onConflict("id", { update: legal })
row.pipe(onId)
Query.upsert(ledger, values, "id", legal)
Query.merge(ledger, copy, Query.eq(ledger.id, copy.id), {
  whenMatched: { update: legal }, whenNotMatched: { values }
})
My.Query.update([ledger, copy] as const, { ledger: legal, copy: { amount: 2 } })
const change = Query.onConflict("id", { update })
row.pipe(Query.onConflict("id", { update: { amount: 3 } }))
// @ts-expect-error a stored expression cannot be assigned in a reusable conflict action
row.pipe(change)
// @ts-expect-error conflicting values must also match the target column type
row.pipe(Query.onConflict("id", { update: { amount: "wrong" } }))
// @ts-expect-error upsert inserts must omit generated columns
Query.upsert(ledger, { ...values, doubled: 4 }, "id")
// @ts-expect-error upsert updates must omit generated columns
Query.upsert(ledger, values, "id", update)
// @ts-expect-error MERGE updates must omit generated columns
Query.merge(ledger, copy, Query.eq(ledger.id, copy.id), { whenMatched: { update } })
// @ts-expect-error MERGE inserts must omit generated columns
Query.merge(ledger, copy, Query.eq(ledger.id, copy.id), { whenNotMatched: { values: { ...values, doubled: 4 } } })
// @ts-expect-error multi-table assignments check each target separately
My.Query.update([ledger, copy] as const, { ledger: update, copy: { amount: 2 } })

// Conditional fields contribute dependencies only when an expression is possible.
// Optional keys are reflected in the result without introducing an undefined source.
declare const enabled: boolean
const log = Table.make("log", {
  id: Column.int().pipe(Column.primaryKey),
  label: Column.text(),
  note: Column.text().pipe(Column.nullable)
})
const otherLog = Table.alias(log, "other_log")
const payload = { id: 1, label: "ok", ...(enabled ? { note: "review" } : {}) }
const insert = Query.insert(log, payload)
const fields = { id: log.id, ...Query.includeIf(enabled, { label: log.label }) }
const read = Query.select(fields).pipe(Query.from(log))
const returned = insert.pipe(Query.returning(fields))
type OptionalRow = { readonly id: number; readonly label?: string }
type Read = Assert<Equal<Query.ResultRow<typeof read>, OptionalRow>>
type Returned = Assert<Equal<Query.ResultRow<typeof returned>, OptionalRow>>
postgres.execute(read)
postgres.execute(returned)
postgres.execute(read.pipe(Query.groupBy(log.id, log.label)))
// The entire primary key determines the possible label.
postgres.execute(read.pipe(Query.groupBy(log.id)))
// @ts-expect-error An unrelated non-key field cannot determine the result.
postgres.execute(read.pipe(Query.groupBy(log.note)))
postgres.execute(Query.update(log, { label: "ok", ...(enabled ? { note: log.label } : {}) }))
postgres.execute(Query.upsert(log, payload, "id"))
const unbound = enabled ? copy.amount : 1
// @ts-expect-error one possible value references an unbound table
postgres.execute(Query.update(ledger, { amount: unbound }))
// @ts-expect-error the same dependency is needed inside an insert
postgres.execute(Query.insert(ledger, { id: 1, amount: unbound }))
// @ts-expect-error the update arm also checks conditional dependencies
postgres.execute(Query.upsert(ledger, values, "id", { amount: unbound }))
// @ts-expect-error optional assignments still contribute all possible sources
postgres.execute(Query.update(log, { label: "ok", ...(enabled ? { note: otherLog.label } : {}) }))

const optionalWhere = Query.includeIf(enabled, { where: Query.regexMatch(log.label, "^ok") })
const guardedAction = insert.pipe(Pg.Query.onConflict("id", { update: { label: "ok" }, ...optionalWhere }))
const guardedTarget = insert.pipe(Pg.Query.onConflict({ columns: ["id"], ...optionalWhere }, { update: { label: "ok" } }))
type GuardFeatures = "insertConflict" | "conflictWhere" | "regex"
type GuardedAction = Assert<Equal<Query.RequirementsOf<typeof guardedAction>, GuardFeatures>>
type GuardedTarget = Assert<Equal<Query.RequirementsOf<typeof guardedTarget>, GuardFeatures>>
postgres.execute(guardedAction)
postgres.execute(guardedTarget)
// @ts-expect-error MySQL cannot evaluate a possible conflict WHERE
mysql.execute(guardedAction)
// @ts-expect-error the same feature applies to a conditional target predicate
mysql.execute(guardedTarget)
// @ts-expect-error SQLite does not support the nested regex predicate
sqlite.execute(guardedAction)
const changeLabel = Query.onConflict("id", { update: { label: Pg.Function.upper("ok") } })
postgres.execute(insert.pipe(changeLabel))
// @ts-expect-error the reusable action contains a PostgreSQL expression
sqlite.execute(insert.pipe(changeLabel))
// @ts-expect-error only the insert target is in scope for this assignment
postgres.execute(row.pipe(Query.onConflict("id", { update: { amount: copy.amount } })))
const on = Query.eq(ledger.id, copy.id)
postgres.execute(Query.merge(ledger, copy, on, { whenMatched: { delete: true, predicate: false } }))
postgres.execute(Query.merge(ledger, copy, on, { whenMatched: { update: { amount: unbound } } }))
postgres.execute(Query.merge(ledger, copy, on, { whenNotMatched: { values, predicate: null } }))
const foreignMerge = Query.merge(log, copy, Query.eq(log.id, copy.id), {
  whenMatched: { update: { label: "ok" } },
  whenNotMatched: { values: { id: copy.id, label: Sq.Function.upper("x") } }
})
// @ts-expect-error both MERGE actions must be legal on PostgreSQL
postgres.execute(foreignMerge)

// The target is visible only in the matched arm and in conflict or RETURNING expressions.
const targetInValues = Query.insert(ledger, { id: 1, amount: ledger.amount })
// @ts-expect-error column references in VALUES need a source
postgres.execute(targetInValues)
// @ts-expect-error ON CONFLICT and RETURNING cannot resolve an illegal VALUES reference
postgres.execute(targetInValues.pipe(onId, Query.returning({ id: ledger.id })))
// @ts-expect-error the insert arm of an upsert has no current target row
postgres.execute(Query.upsert(ledger, { ...values, amount: ledger.amount }, "id"))
postgres.execute(Query.upsert(ledger, values, "id", { amount: ledger.amount }))
const invalidPredicate = Query.merge(ledger, copy, on, {
  whenNotMatched: { predicate: Query.eq(ledger.id, 1), values }
})
const invalidValue = Query.merge(ledger, copy, on, {
  whenNotMatched: { values: { id: copy.id, amount: ledger.amount } }
})
// @ts-expect-error NOT MATCHED has no target to filter
postgres.execute(invalidPredicate)
// @ts-expect-error NOT MATCHED cannot insert a value taken from the missing row
postgres.execute(invalidValue)
postgres.execute(Query.merge(ledger, copy, on, {
  whenMatched: { predicate: Query.eq(ledger.id, 1), update: { amount: ledger.amount } },
  whenNotMatched: { predicate: Query.eq(copy.id, 2), values: { id: copy.id, amount: copy.amount } }
}))

const maybeEmpty = enabled ? { amount: 1 } : {}
// @ts-expect-error optional assignments alone can produce an empty SET
Query.update(ledger, maybeEmpty)
// @ts-expect-error a conflict action must not silently become DO NOTHING
Query.onConflict("id", { update: maybeEmpty })
// @ts-expect-error the same rule applies to upsert
Query.upsert(ledger, values, "id", maybeEmpty)
// @ts-expect-error a MERGE update needs at least one assignment
Query.merge(ledger, copy, on, { whenMatched: { update: maybeEmpty } })
// @ts-expect-error a multi-table update cannot leave every target unassigned
My.Query.update([ledger, copy] as const, { ledger: {}, copy: maybeEmpty })
mysql.execute(My.Query.update([ledger, copy] as const, { ledger: {}, copy: { amount: 1 } }))

// Choosing a target or source at runtime does not make both aliases visible.
const other = Table.make("other", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
const either = enabled ? ledger : other
postgres.execute(Query.insert(either, values).pipe(onId))
// @ts-expect-error one possible target has no ledger binding in RETURNING
postgres.execute(Query.insert(either, values).pipe(Query.returning({ id: ledger.id })))
// @ts-expect-error one possible target has no ledger binding in the conflict action
postgres.execute(Query.insert(either, values).pipe(Query.onConflict("id", { update: { amount: ledger.amount } })))
// @ts-expect-error only the actual target can supply the current amount
postgres.execute(Query.update(either, { amount: ledger.amount }))
// @ts-expect-error every insert target requires its own mandatory keys
Query.insert(enabled ? other : Table.make("extra", { id: Column.int(), amount: Column.int(), label: Column.text() }), values)
// @ts-expect-error a possible duplicate FROM alias would make the UPDATE ambiguous
Query.update(ledger, legal).pipe(Query.from(either))
// @ts-expect-error the USING source may be the target itself
Query.merge(ledger, either, true, { whenMatched: { delete: true } })

const source = Query.select({ id: copy.id, amount: copy.amount }).pipe(Query.from(copy))
const beforeSource = Query.insert(ledger).pipe(
  Query.onConflict("id", { update: { amount: copy.amount } }),
  Query.from(source)
)
// @ts-expect-error the SELECT's copy binding is not visible to ON CONFLICT
postgres.execute(beforeSource)
