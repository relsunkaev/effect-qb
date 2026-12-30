import { Checked, Column, Query as Q, PrimaryKey, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const users = Table.make("users", {
  id: Column.int().pipe(Column.primaryKey), team: Column.int(), score: Column.int()
})
const scores = Table.make("scores", {
  id: Column.int().pipe(Column.primaryKey), team: Column.int(), score: Column.int()
})
const events = Table.make("events", { id: Column.int(), score: Column.int() })
const keyedFields = { id: Column.int(), score: Column.int() }
const declared = Table.make("declared", keyedFields)
class Declared extends Table.Class<Declared, "public", "declared">("declared")(keyedFields) {
  static override readonly [Table.options] = [Unique.make((t: typeof declared) => t.id)] as const
}
const team = Table.make("team", { id: Column.int(), org: Column.int(), score: Column.int() }).pipe(
  PrimaryKey.make(t => [t.id, t.org])
)
declare const coin: boolean
const base = Q.select({ id: users.id, score: scores.score }).pipe(Q.from(users))
const id = Q.eq(users.id, scores.id)
const sameTeam = Q.eq(users.team, scores.team)
const local = Q.gt(users.id, 1)
const foreign = Q.gt(scores.id, 1)
export const connectScores = Checked.connectedJoin("left", scores, Q.and(local, id))
export const connected = base.pipe(connectScores)
const maybe: Q.ResultRow<typeof connected> = { id: 1, score: null }
base.pipe(Checked.connectedJoin("inner", scores, Q.or(id, sameTeam)))
base.pipe(Checked.connectedJoin("right", scores, id))
base.pipe(Checked.connectedJoin("left", scores, Q.not(Q.or(id, foreign))))
// @ts-expect-error Negation turns this condition into two alternatives.
base.pipe(Checked.connectedJoin("left", scores, Q.not(Q.and(id, foreign))))
// @ts-expect-error A dynamic operand must connect the two sources in every branch.
base.pipe(Checked.connectedJoin("left", scores, Q.eq(coin ? scores.id : users.id, 1)))
base.pipe(Checked.connectedJoin("full", scores, id))
base.pipe(Q.crossJoin(scores))
base.pipe(Q.leftJoin(scores, local))
Pg.Renderer.make().render(connected)
My.Renderer.make().render(connected)
Sq.Renderer.make().render(connected)
// @ts-expect-error Only references the preceding table.
base.pipe(Checked.connectedJoin("inner", scores, local))
// @ts-expect-error Only references the new table.
base.pipe(Checked.connectedJoin("left", scores, foreign))
// @ts-expect-error Each disjunct needs a connection.
base.pipe(Checked.connectedJoin("left", scores, Q.or(id, foreign)))
// @ts-expect-error Independent filters do not relate the two sides.
base.pipe(Checked.connectedJoin("left", scores, Q.and(local, foreign)))
// @ts-expect-error The outer table has not been introduced in this query.
base.pipe(Checked.connectedJoin("left", scores, Q.eq(events.id, scores.id)))
// @ts-expect-error Explicit Cartesian intent uses crossJoin.
base.pipe(Checked.connectedJoin("inner", scores, true))

const update = Q.update(users, { score: scores.score })
const keyed = update.pipe(Q.from(scores), Q.where(id))
export const strictUpdate = keyed.pipe(Checked.requireSingleSource)
Pg.Renderer.make().render(strictUpdate)
Sq.Renderer.make().render(strictUpdate)
const mysql = Q.update(users, { score: scores.score }).pipe(Q.innerJoin(scores, id), Checked.requireSingleSource)
My.Renderer.make().render(mysql)
Q.delete(users).pipe(Q.innerJoin(scores, id), Checked.requireSingleSource)
const multi = My.Query.update([users, scores] as const, { users: { score: 1 }, scores: { score: 2 } })
multi.pipe(Q.where(id), Checked.requireSingleSource)
const composite = Q.update(users, { score: team.score }).pipe(Q.from(team))
composite.pipe(Q.where(Q.eq(team.org, users.team)), Q.where(Q.eq(team.id, users.id)), Checked.requireSingleSource)
const merge = Q.merge(users, scores, id, { whenMatched: { predicate: local, update: { score: scores.score } } })
export const strictMerge = Checked.requireSingleSource(merge)
Pg.Renderer.make().render(strictMerge)
Q.merge(users, Declared, Q.eq(users.id, Declared.id), { whenMatched: { delete: true } }).pipe(Checked.requireSingleSource)
// @ts-expect-error A class key must match the declared column.
Q.merge(users, Declared, Q.eq(users.id, Declared.score), { whenMatched: { delete: true } }).pipe(Checked.requireSingleSource)
const top = Q.select({ score: events.score }).pipe(Q.from(events), Q.orderBy(events.score, "desc"), Q.limit(1), Q.as("top"))
const sometimes = Q.select({ score: events.score }).pipe(Q.from(events), Q.when(coin, Q.limit(1)), Q.as("sometimes"))
// @ts-expect-error An optional LIMIT may leave a source unreduced.
Q.update(users, { score: 1 }).pipe(Q.from(sometimes), Checked.requireSingleSource)
const total = Q.select({ score: Q.count(events.id) }).pipe(Q.from(events), Q.as("total"))
Q.update(users, { score: top.score }).pipe(Q.from(top), Checked.requireSingleSource)
Q.merge(users, total, true, { whenMatched: { update: { score: 0 } } }).pipe(Checked.requireSingleSource)
const filtered = Q.select({ score: Q.literal(1) }).pipe(Q.from(events), Q.having(Q.literal(true)), Q.as("filtered"))
// @ts-expect-error A MySQL HAVING filter alone does not reduce a source to one row.
Q.update(users, { score: 1 }).pipe(Q.from(filtered), Checked.requireSingleSource)
const perUser = Q.select({ owner: events.id, latest: Q.max(events.score) }).pipe(
  Q.from(events), Q.groupBy(events.id), Q.as("per_user")
)
const perScore = Q.select({ owner: events.id, score: events.score }).pipe(
  Q.from(events), Q.groupBy(events.id, events.score), Q.as("per_score")
)
Q.update(users, { score: 1 }).pipe(Q.from(perUser), Q.where(Q.eq(users.id, perUser.owner)), Checked.requireSingleSource)
Q.merge(users, perUser, Q.eq(perUser.owner, users.id), { whenMatched: { delete: true } }).pipe(Checked.requireSingleSource)
// @ts-expect-error One row per user and score is still many rows per user.
Q.merge(users, perScore, Q.eq(perScore.owner, users.id), { whenMatched: { delete: true } }).pipe(Checked.requireSingleSource)
// @ts-expect-error The missing source must be bound before checking the write.
Checked.requireSingleSource(update)
const single = Q.values([{ score: 1 }]).pipe(Q.as("single"))
Q.update(users, { score: single.score }).pipe(Q.from(single), Checked.requireSingleSource)
// @ts-expect-error An unfiltered source may match many rows.
update.pipe(Q.from(scores), Checked.requireSingleSource)
// @ts-expect-error A key on the target does not constrain the source.
Q.update(users, { score: events.score }).pipe(Q.from(events), Q.where(Q.eq(users.id, events.id)), Checked.requireSingleSource)
// @ts-expect-error The full source key must be constrained.
composite.pipe(Q.where(Q.eq(team.org, users.team)), Checked.requireSingleSource)
// @ts-expect-error An action predicate does not constrain MERGE ON.
Q.merge(users, scores, sameTeam, { whenMatched: { predicate: id, delete: true } }).pipe(Checked.requireSingleSource)
// @ts-expect-error Joins on unrelated fields remain many-to-many.
update.pipe(Q.innerJoin(scores, sameTeam), Checked.requireSingleSource)
// @ts-expect-error Each additional input also needs a proof.
keyed.pipe(Q.from(events), Checked.requireSingleSource)
// @ts-expect-error Multi-table writes require uniqueness in both directions.
multi.pipe(Q.where(sameTeam), Checked.requireSingleSource)
// @ts-expect-error A reduction needs to guarantee at most one row.
Q.update(users, { score: 1 }).pipe(Q.from(Q.select({ id: events.id }).pipe(Q.from(events), Q.limit(2), Q.as("two"))), Checked.requireSingleSource)
// @ts-expect-error This is a write policy.
Checked.requireSingleSource(connected)
// @ts-expect-error A key test on only one alternative is insufficient.
keyed.pipe(Q.from(team), Q.where(coin ? Q.eq(team.id, users.id) : Q.eq(team.org, users.team)), Checked.requireSingleSource)
// @ts-expect-error The fully checked branch must not hide the unmatched alternative.
Checked.requireSingleSource(coin ? keyed : update.pipe(Q.from(scores)))
