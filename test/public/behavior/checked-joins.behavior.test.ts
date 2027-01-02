import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { Checked, Column, PrimaryKey, Query as Q, Table, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const users = Table.make("users", {
  id: Column.int().pipe(Column.primaryKey), team: Column.int(), score: Column.int()
})
const scores = Table.make("scores", {
  id: Column.int().pipe(Column.primaryKey), team: Column.int(), score: Column.int()
})
const keyedFields = { id: Column.int(), score: Column.int() }
const declared = Table.make("declared", keyedFields)
class Declared extends Table.Class<Declared, "public", "declared">("declared")(keyedFields) {
  static override readonly [Table.options] = [Unique.make((t: typeof declared) => t.id)] as const
}
const team = Table.make("team", { id: Column.int(), org: Column.int(), score: Column.int() }).pipe(
  PrimaryKey.make(t => [t.id, t.org])
)
const base = Q.select({ id: users.id, score: scores.score }).pipe(Q.from(users))
const id = Q.eq(users.id, scores.id)
const sameTeam = Q.eq(users.team, scores.team)
const local = Q.gt(users.id, 1)
const foreign = Q.gt(scores.id, 1)
const update = Q.update(users, { score: scores.score })
const assertOne = unsafeAny(Checked.requireSingleSource)

test("connected joins preserve SQL and keep independent filters distinct from a link", () => {
  const join = Checked.connectedJoin("left", scores, Q.and(local, id))
  const pg = Pg.Renderer.make()
  expect(pg.render(base.pipe(join))).toEqual(pg.render(base.pipe(Q.leftJoin(scores, Q.and(local, id)))))
  expect(pg.render(base.pipe(Checked.connectedJoin("inner", scores, Q.or(id, sameTeam)))).sql).toContain(" or ")
  expect(pg.render(base.pipe(Q.leftJoin(scores, local))).sql).toContain("left join")
  expect(pg.render(base.pipe(Q.crossJoin(scores))).sql).toContain("cross join")
  const checked = unsafeAny(Checked.connectedJoin)
  for (const predicate of [true, local, foreign, Q.and(local, foreign), Q.or(id, local), Q.not(Q.and(id, foreign))]) {
    expect(() => checked("inner", scores, predicate)(base)).toThrow(/both sides/)
  }
})

test("strict updates reject unkeyed sources and accept complete keys across filters", () => {
  expect(() => assertOne(update)).toThrow(/Missing write source/)
  const from = update.pipe(Q.from(scores))
  expect(() => assertOne(from)).toThrow(/one row/)
  expect(() => assertOne(from.pipe(Q.where(sameTeam)))).toThrow(/one row/)
  const composite = Q.update(users, { score: team.score }).pipe(Q.from(team), Q.where(Q.eq(team.org, users.team)))
  expect(() => assertOne(composite)).toThrow(/one row/)
  const complete = composite.pipe(Q.where(Q.eq(team.id, users.id)))
  expect(Checked.requireSingleSource(complete)).toBe(complete)
  const mysql = update.pipe(Q.innerJoin(scores, id))
  expect(My.Renderer.make().render(Checked.requireSingleSource(mysql)).sql).toContain("join")
  expect(() => assertOne(update.pipe(Q.innerJoin(scores, sameTeam)))).toThrow(/one row/)
  const multi = My.Query.update([users, scores] as const, { users: { score: 1 }, scores: { score: 2 } })
  expect(() => assertOne(multi.pipe(Q.where(sameTeam)))).toThrow(/one row/)
  expect(() => Checked.requireSingleSource(multi.pipe(Q.where(id)))).not.toThrow()
  expect(() => assertOne(base)).toThrow(/UPDATE/)
})

test("MERGE checks the match predicate and accepts explicit reductions", () => {
  const keyed = Q.merge(users, scores, id, { whenMatched: { predicate: local, update: { score: scores.score } } })
  expect(Checked.requireSingleSource(keyed)).toBe(keyed)
  const unkeyed = Q.merge(users, scores, sameTeam, { whenMatched: { predicate: id, delete: true } })
  expect(() => assertOne(unkeyed)).toThrow(/one row/)
  const declaredKey = Q.merge(users, Declared, Q.eq(users.id, Declared.id), { whenMatched: { delete: true } })
  expect(Checked.requireSingleSource(declaredKey)).toBe(declaredKey)
  expect(() => assertOne(Q.merge(users, Declared, Q.eq(users.id, Declared.score), { whenMatched: { delete: true } }))).toThrow(/one row/)
  const ranked = Q.select({ score: scores.score }).pipe(Q.from(scores), Q.orderBy(scores.score))
  const top = ranked.pipe(Q.limit(1), Q.as("top"))
  const two = ranked.pipe(Q.limit(2), Q.as("two"))
  const aggregate = Q.select({ score: Q.count(scores.id) }).pipe(Q.from(scores), Q.as("agg"))
  expect(() => Q.merge(users, top, true, { whenMatched: { update: { score: top.score } } }).pipe(Checked.requireSingleSource)).not.toThrow()
  expect(() => Q.update(users, { score: 1 }).pipe(Q.from(aggregate), Checked.requireSingleSource)).not.toThrow()
  expect(() => assertOne(Q.update(users, { score: two.score }).pipe(Q.from(two)))).toThrow(/one row/)
  const filtered = Q.select({ score: Q.literal(1) }).pipe(Q.from(scores), Q.having(Q.literal(true)), Q.as("filtered"))
  expect(() => assertOne(Q.update(users, { score: 1 }).pipe(Q.from(filtered)))).toThrow(/one row/)
  const perTeam = Q.select({ owner: scores.team, latest: Q.max(scores.score) }).pipe(
    Q.from(scores), Q.groupBy(scores.team), Q.as("per_team")
  )
  const perScore = Q.select({ owner: scores.team, score: scores.score }).pipe(
    Q.from(scores), Q.groupBy(scores.team, scores.score), Q.as("per_score")
  )
  const reduced = Q.merge(users, perTeam, Q.eq(perTeam.owner, users.team), { whenMatched: { delete: true } })
  const multiple = Q.merge(users, perScore, Q.eq(perScore.owner, users.team), { whenMatched: { delete: true } })
  expect(Checked.requireSingleSource(reduced)).toBe(reduced)
  expect(() => assertOne(multiple)).toThrow(/one row/)
  const single = Q.values([{ score: 1 }]).pipe(Q.as("single"))
  expect(() => Q.update(users, { score: single.score }).pipe(Q.from(single), Checked.requireSingleSource)).not.toThrow()
})

test("SQLite executes exactly the checked UPDATE FROM and left join", () => {
  const db = new Database(":memory:")
  try {
    db.exec(`
      create table users (id integer primary key, team integer not null, score integer not null);
      create table scores (id integer primary key, team integer not null, score integer not null);
      insert into users values (1, 1, 0), (2, 1, 0), (3, 1, 0);
      insert into scores values (2, 1, 7), (1, 1, 6);
    `)
    const renderer = Sq.Renderer.make()
    const change = update.pipe(Q.from(scores), Q.where(id), Checked.requireSingleSource)
    const look = base.pipe(Checked.connectedJoin("left", scores, id), Q.orderBy(users.id))
    db.run(renderer.render(change).sql)
    expect(db.query("select score from users order by id").values()).toEqual([[6], [7], [0]])
    expect(db.query(renderer.render(look).sql).all()).toEqual([{ id: 1, score: 6 }, { id: 2, score: 7 }, { id: 3, score: null }])
  } finally {
    db.close()
  }
})
