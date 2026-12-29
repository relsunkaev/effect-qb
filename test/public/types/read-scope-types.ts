import { Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const users = Table.make("users", { id: Column.int(), manager: Column.int().pipe(Column.nullable) })
const managers = Table.alias(users, "managers")
const owners = Table.alias(users, "owners")
const manager = Q.eq(users.manager, managers.id)
const owner = Q.eq(users.id, owners.id)
const ids = Q.select({ id: users.id }).pipe(Q.from(users))
const renderer = Pg.Renderer.make()
declare const enabled: boolean

// A conditional join cannot supply two different aliases at once.
const source = enabled ? managers : owners
const both = Q.select({ id: users.id, manager: managers.id }).pipe(Q.from(users))
// @ts-expect-error an outstanding projection does not allow replacing the first FROM
both.pipe(Q.from(managers))
// @ts-expect-error a conditional FROM may have already supplied the source
Q.select({ id: users.id }).pipe(Q.when(enabled, Q.from(users)), Q.from(users))
const onlyJoined = Q.select({ manager: managers.id }).pipe(Q.from(users))
// @ts-expect-error the projection is incomplete until the join supplies its alias
renderer.render(onlyJoined)
renderer.render(onlyJoined.pipe(Q.leftJoin(managers, manager)))
// @ts-expect-error one branch lacks the projection's manager
renderer.render(both.pipe(Q.crossJoin(source)))
// @ts-expect-error one branch lacks the predicate's manager
renderer.render(ids.pipe(Q.leftJoin(source, manager)))
// @ts-expect-error one branch would duplicate an existing alias
ids.pipe(Q.innerJoin(enabled ? users : owners, owner))
const maybeManagers = ids.pipe(Q.when(enabled, Q.leftJoin(managers, manager)))
// @ts-expect-error the conditional input may already contain managers
maybeManagers.pipe(Q.leftJoin(managers, manager))
renderer.render(maybeManagers.pipe(Q.leftJoin(owners, owner)))
renderer.render(ids.pipe(Q.crossJoin(source)))
renderer.render(ids.pipe(Q.leftJoin(source, true)))

// A JOIN can see earlier sources or an outer query, never a later local alias.
const correlated = ids.pipe(Q.leftJoin(owners, Q.eq(owners.id, managers.id)))
// @ts-expect-error managers cannot be bound by a later JOIN
correlated.pipe(Q.innerJoin(managers, manager))
// @ts-expect-error the intervening modifier cannot hide an earlier ON reference
correlated.pipe(Q.limit(1), Q.crossJoin(managers))
renderer.render(Q.select({ id: managers.id, active: Q.exists(correlated) }).pipe(Q.from(managers)))
renderer.render(ids.pipe(Q.innerJoin(managers, manager), Q.leftJoin(owners, Q.eq(owners.id, managers.id))))

// A dynamic grouping expression only covers the key that is actually chosen.
const totals = Q.select({ id: users.id, count: Q.count(users.id) }).pipe(Q.from(users))
// @ts-expect-error the manager branch would leave the selected id ungrouped
renderer.render(totals.pipe(Q.groupBy(enabled ? users.id : users.manager)))
// @ts-expect-error the alternative grouping still groups the query even without an aggregate
renderer.render(ids.pipe(Q.groupBy(enabled ? users.id : users.manager)))
renderer.render(totals.pipe(Q.groupBy(enabled ? users.id : users.manager, users.id)))
renderer.render(totals.pipe(Q.groupBy(enabled ? users.id : users.manager), Q.groupBy(users.id)))

// A later join or predicate cannot borrow grouping keys from another branch.
const groupedTotals = enabled ? totals.pipe(Q.groupBy(users.id)) : totals.pipe(Q.groupBy(users.manager))
const joinedTotals = groupedTotals.pipe(Q.leftJoin(owners, owner), Q.where(Q.gt(users.id, 0)))
// @ts-expect-error the second branch still doesn't group the selected id
renderer.render(joinedTotals)
renderer.render(joinedTotals.pipe(Q.groupBy(users.id)))

// Applying another modifier must preserve the distinct facts of each branch.
const optional = ids.pipe(Q.when(enabled, Q.rightJoin(managers, manager)))
const ordered = optional.pipe(Q.orderBy(users.id))
const page = optional.pipe(Q.distinct(), Q.limit(3))
const group = optional.pipe(Q.groupBy(users.id))
const joined = optional.pipe(Q.crossJoin(owners))
const continued = optional.pipe(Q.leftJoin(owners, owner))
const missing: { id: null } = { id: null }
const validOrder: Q.ResultRow<typeof ordered> = missing
const validPage: Q.ResultRow<typeof page> = missing
const validGroup: Q.ResultRow<typeof group> = missing
const validJoin: Q.ResultRow<typeof joined> = missing
const validContinuation: Q.ResultRow<typeof continued> = missing
// @ts-expect-error The id type must still be numeric when present.
const wrong: Q.ResultRow<typeof ordered> = { id: "1" }
const mixed = (enabled ? both.pipe(Q.innerJoin(managers, manager)) : both.pipe(Q.leftJoin(managers, manager)))
  .pipe(Q.orderBy(users.id))
const possibleAbsence: Q.ResultRow<typeof mixed> = { id: 1, manager: null }
const filtered = Q.select({ id: users.manager }).pipe(
  Q.from(users), Q.when(enabled, Q.where(Q.isNotNull(users.manager))), Q.where(Q.gt(users.id, 0))
)
const stillOptional: Q.ResultRow<typeof filtered> = missing
const required = filtered.pipe(Q.where(Q.isNotNull(users.manager)))
// @ts-expect-error the last filter applies to both branches
const neverMissing: Q.ResultRow<typeof required> = missing
renderer.render(ordered)
My.Renderer.make().render(ordered)
Sq.Renderer.make().render(ordered)

const optionalId = Q.includeIf(enabled, { id: users.id })
// @ts-expect-error the entire RETURNING clause can disappear
Q.returning({ ...optionalId })
// @ts-expect-error nested projections must also include a column
Q.returning({ manager: users.manager, detail: optionalId })
const deleteRows = Q.delete(users)
renderer.render(deleteRows.pipe(Q.returning({ manager: users.manager, ...optionalId })))
renderer.render(deleteRows.pipe(Q.returning({ 0: users.id })))
