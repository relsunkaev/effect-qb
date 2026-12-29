import { Column, Query as Q, Table } from "effect-qb"
import * as Mysql from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"

const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
const target = Table.make("balances", fields)
const source = Table.make("updates", fields)
const row = { id: 1, amount: 10 }
const incoming = Q.excluded(target.amount)
const update = { amount: incoming }
const where = Q.gt(incoming, 0)
const insert = Q.insert(target, row)
const upsert = Q.upsert(target, row, "id", update)
const on = Q.eq(target.id, source.id)
const nested = Q.select({ amount: incoming })
const render = Pg.Renderer.make().render

// The conflict action binds EXCLUDED even when it occurs inside a subquery.
render(upsert.pipe(Q.returning({ amount: target.amount })))
render(insert.pipe(Pg.Query.onConflict({ columns: "id", where: Q.gt(target.amount, 0) }, { update, where })))
render(insert.pipe(Pg.Query.onConflict("id", { update, where: Q.exists(nested) })))
const nestedUpsert = Q.upsert(target, row, "id", { amount: Q.coalesce(Q.scalar(nested), 0) })
render(nestedUpsert)
Mysql.Renderer.make().render(nestedUpsert)
Sqlite.Renderer.make().render(nestedUpsert)
Mysql.Renderer.make().render(upsert)
Sqlite.Renderer.make().render(upsert)
Sqlite.Renderer.make().render(insert.pipe(Sqlite.Query.onConflict("id", { update, where })))

// The arbiter predicate comes before the action, even when both share an expression.
// @ts-expect-error EXCLUDED is unavailable in the index predicate
render(insert.pipe(Pg.Query.onConflict({ columns: "id", where }, { update, where })))
// @ts-expect-error an action cannot supply EXCLUDED to the INSERT input
render(Q.upsert(target, { id: 1, amount: incoming }, "id", update))
// @ts-expect-error an ordinary INSERT has no incoming pseudo-table
render(Q.insert(target, { id: 1, amount: incoming }))
// @ts-expect-error adding the action later must preserve requirements from the input
render(Q.insert(target, { id: 1, amount: incoming }).pipe(Q.onConflict("id", { update })))
// @ts-expect-error the action binding has ended by RETURNING
render(upsert.pipe(Q.returning({ amount: incoming })))
// @ts-expect-error RETURNING subqueries cannot borrow the conflict action either
Pg.Executor.make().execute(insert.pipe(Q.onConflict("id", { update }), Q.returning({ value: Q.scalar(nested) })))
// @ts-expect-error UPDATE assignments are outside a conflict action
render(Q.update(target, update).pipe(Q.allowAllRows))
// @ts-expect-error an UPDATE predicate cannot see EXCLUDED
Mysql.Renderer.make().render(Q.update(target, { amount: 1 }).pipe(Q.where(where)))
// @ts-expect-error a standalone query cannot supply EXCLUDED
Sqlite.Renderer.make().render(nested)
// @ts-expect-error a conditional plan must bind EXCLUDED in every branch
render(Math.random() > 0.5 ? nested : Q.select({ amount: Q.literal(1) }))

// @ts-expect-error MERGE is independent of INSERT conflict handlers
render(Q.merge(target, source, on, { whenMatched: { update } }))
// @ts-expect-error MERGE ON cannot see EXCLUDED
render(Q.merge(target, source, where, { whenMatched: { delete: true } }))
// @ts-expect-error a WHEN predicate cannot see EXCLUDED
render(Q.merge(target, source, on, { whenMatched: { delete: true, predicate: where } }))
// @ts-expect-error the unmatched action cannot read EXCLUDED
render(Q.merge(target, source, on, { whenNotMatched: { values: { id: source.id, amount: incoming } } }))
