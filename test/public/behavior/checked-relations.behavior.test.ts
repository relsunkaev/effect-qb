import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { Casing, Column, ForeignKey, PrimaryKey, Query as Q, Table } from "effect-qb"
import * as Relation from "effect-qb/relations"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const authors = Table.make("authors", {
  id: Column.int().pipe(Column.primaryKey),
  code: Column.int().pipe(Column.nullable, Column.unique),
  rank: Column.int()
})
const posts = Table.make("posts", {
  author: Column.int().pipe(Column.references(() => authors.id)),
  editor: Column.int().pipe(Column.nullable, Column.references(() => authors.id)),
  writer: Column.int(),
  deferred: Column.int().pipe(Pg.Column.foreignKey({ target: () => authors.id, deferrable: true }))
})
const author = Table.alias(authors, "author")
const byId = Q.eq(author.id, posts.author)
const team = Table.make("team", { org: Column.int(), id: Column.int() }).pipe(PrimaryKey.make(t => [t.org, t.id]))
const roster = Table.make("roster", { org: Column.int(), team: Column.int() })
class Roster extends Table.Class<Roster, "public", "roster">("roster")({ org: Column.int(), team: Column.int() }) {
  static override readonly [Table.options] = [
    ForeignKey.make((t: typeof roster) => [t.org, t.team] as const, () => [team.org, team.id] as const)
  ] as const
}
const member = Table.make("member", { org: Column.int(), team: Column.int() }).pipe(
  ForeignKey.make(t => [t.org, t.team], () => [team.org, team.id])
)
const id = Q.eq(team.id, member.team)
const org = Q.eq(member.org, team.org)

test("only an enforced non-null foreign key with no additional filter proves existence", () => {
  const link = Relation.checkedOne({ from: posts, to: author, on: byId })
  expect(link.required).toBe(true)
  expect(link.kind).toBe("one")
  expect(link.to).toBe(author)
  expect(link.on).toBe(byId)
  expect(Object.isFrozen(link)).toBe(true)
  expect(Relation.checkedOne({ from: posts, to: author, on: Q.eq(posts.editor, author.id) }).required).toBe(false)
  expect(Relation.checkedOne({ from: posts, to: author, on: Q.eq(author.code, posts.author) }).required).toBe(false)
  expect(Relation.checkedOne({ from: posts, to: author, on: Q.eq(posts.writer, author.id) }).required).toBe(false)
  expect(Relation.checkedOne({ from: posts, to: author, on: Q.eq(posts.deferred, author.id) }).required).toBe(false)
  expect(Relation.checkedOne({ ...link, on: Q.and(byId, Q.gt(author.rank, 1)) }).required).toBe(false)
  const shadow = Table.make("authors", { id: Column.int().pipe(Column.primaryKey) }, "archive")
  expect(Relation.checkedOne({ from: posts, to: shadow, on: Q.eq(posts.author, shadow.id) }).required).toBe(false)
})

test("composite foreign keys require the exact column pairing in either order", () => {
  expect(Relation.checkedOne({
    from: Roster, to: team, on: Q.and(Q.eq(team.id, Roster.team), Q.eq(Roster.org, team.org))
  }).required).toBe(true)
  expect(Relation.checkedOne({
    from: Roster, to: team, on: Q.and(Q.eq(team.id, Roster.org), Q.eq(Roster.team, team.org))
  }).required).toBe(false)
  expect(Relation.checkedOne({ from: member, to: team, on: Q.and(id, org) }).required).toBe(true)
  const swapped = Q.and(Q.eq(member.team, team.org), Q.eq(team.id, member.org))
  expect(Relation.checkedOne({ from: member, to: team, on: swapped }).required).toBe(false)
  const filtered = Q.and(org, Q.and(id, Q.gt(team.id, 0)))
  expect(Relation.checkedOne({ from: member, to: team, on: filtered }).required).toBe(false)
})

test("a referenced table must use the same physical names as the joined one", () => {
  const fields = { org: Column.int(), id: Column.int() }
  const stored = Casing.make("snake_case").table("gameTeam", fields).pipe(PrimaryKey.make(t => [t.org, t.id]))
  const joined = Table.make("gameTeam", fields).pipe(PrimaryKey.make(t => [t.org, t.id]))
  const members = Table.make("members", fields).pipe(
    ForeignKey.make(t => [t.org, t.id], () => [stored.org, stored.id])
  )
  expect(() => Relation.checkedOne({
    from: members, to: joined, on: Q.and(Q.eq(members.org, joined.org), Q.eq(members.id, joined.id))
  })).toThrow(/physical names/)
})

test("untyped calls reject incomplete keys, null-safe comparisons and ineligible targets", () => {
  const checked = unsafeAny(Relation.checkedOne)
  for (const on of [id, Q.and(id, id), Q.or(id, org), Q.and(id, Q.eq(team.org, team.id))]) {
    expect(() => checked({ from: member, to: team, on })).toThrow(/immediate key/)
  }
  for (const on of [
    Q.eq(posts.writer, author.rank), Q.gt(posts.writer, author.id),
    Q.isNotDistinctFrom(posts.editor, author.code), Q.eq(posts.author, Q.multiply(author.id, 0))
  ]) {
    expect(() => checked({ from: posts, to: author, on })).toThrow(/immediate key/)
  }
  const custom = Table.make("custom", { label: Column.text() }).pipe(
    Table.option({ kind: "index", unique: true, keys: [{ kind: "column", column: "label", collation: "C" }] })
  )
  const labels = Table.make("labels", { label: Column.text() })
  expect(() => checked({ from: labels, to: custom, on: Q.eq(labels.label, custom.label) })).toThrow(/immediate key/)
  const indexed = Table.make("idx", { id: Column.int() })
  const partial = indexed.pipe(Table.option({ kind: "index", columns: ["id"], unique: true, predicate: Q.literal(true) }))
  const deferred = indexed.pipe(Table.option({ kind: "unique", columns: ["id"], deferrable: true }))
  for (const to of [partial, deferred]) {
    expect(() => checked({ from: posts, to, on: Q.eq(posts.writer, to.id) })).toThrow(/immediate key/)
  }
  expect(() => checked({ from: posts, to: author, on: Q.eq(posts.author, authors.id) })).toThrow(/outside/)
})

test("SQLite joins preserve optional rows and use the complete composite key", () => {
  const db = new Database(":memory:")
  try {
    db.exec(`
      pragma foreign_keys = on;
      create table team (org integer not null, id integer not null, primary key (org, id));
      create table member (org integer not null, team integer not null, foreign key (org, team) references team(org, id));
      insert into team values (1, 8), (2, 8);
      insert into member values (1, 8), (2, 8);
    `)
    const full = Relation.checkedOne({ from: member, to: team, on: Q.and(id, org) })
    const partial = Relation.checkedOne({ ...full, on: Q.and(full.on, Q.eq(team.org, 1)) })
    const base = Q.select({ org: member.org, match: team.id }).pipe(Q.from(member))
    const renderer = Sq.Renderer.make()
    const matched = renderer.render(base.pipe(Q.innerJoin(full.to, full.on), Q.orderBy(member.org)))
    const all = renderer.render(base.pipe(Q.leftJoin(partial.to, partial.on), Q.orderBy(member.org)))
    expect(db.query(matched.sql).all()).toEqual([{ org: 1, match: 8 }, { org: 2, match: 8 }])
    expect(db.query(all.sql).all(...all.params as number[])).toEqual([{ org: 1, match: 8 }, { org: 2, match: null }])
  } finally {
    db.close()
  }
})
