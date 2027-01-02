import { Column, ForeignKey, Index, PrimaryKey, Query as Q, Table, Unique } from "effect-qb"
import * as Relation from "effect-qb/relations"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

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
export const writer = Relation.checkedOne({ from: posts, to: author, on: byId })
const required: true = writer.required
const kind: "one" = writer.kind
const byEditor = Relation.checkedOne({ from: posts, to: author, on: Q.eq(posts.editor, author.id) })
const optional: false = byEditor.required
const byCode = Relation.checkedOne({ from: posts, to: author, on: Q.eq(author.code, posts.author) })
const differentColumn: false = byCode.required
const unverified: false = Relation.checkedOne({ from: posts, to: authors, on: Q.eq(posts.writer, authors.id) }).required
const deferred: false = Relation.checkedOne({ from: posts, to: authors, on: Q.eq(posts.deferred, authors.id) }).required
const shadow = Table.make("authors", { id: Column.int().pipe(Column.primaryKey) }, "archive")
const differentSchema: false = Relation.checkedOne({ from: posts, to: shadow, on: Q.eq(posts.author, shadow.id) }).required
const filtered = Relation.checkedOne({ from: posts, to: author, on: Q.and(byId, Q.gt(author.rank, 1)) })
const filteredOptional: false = filtered.required
// @ts-expect-error An additional predicate can remove the matching author.
const mustMatch: true = filtered.required
const read = Q.select({ author: writer.to.id }).pipe(
  Q.from(posts), Q.leftJoin(writer.to, writer.on), Q.where(Relation.exists(writer))
)
Pg.Renderer.make().render(read)
My.Renderer.make().render(read)
Sq.Renderer.make().render(read)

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
const rosterTeam = Relation.checkedOne({
  from: Roster, to: team, on: Q.and(Q.eq(team.id, Roster.team), Q.eq(Roster.org, team.org))
})
const classRequired: true = rosterTeam.required
const crossed = Relation.checkedOne({
  from: Roster, to: team, on: Q.and(Q.eq(team.id, Roster.org), Q.eq(Roster.team, team.org))
})
// @ts-expect-error A different pairing may match no row.
const crossedRequired: true = crossed.required
const id = Q.eq(team.id, member.team)
const org = Q.eq(member.org, team.org)
export const byTeam = Relation.checkedOne({ from: member, to: team, on: Q.and(id, org) })
const filteredTeam: false = Relation.checkedOne({ from: member, to: team, on: Q.and(id, Q.and(Q.gt(team.id, 1), org)) }).required
const unique = Table.make("u", { id: Column.int() }).pipe(Unique.make(t => t.id))
Relation.checkedOne({ from: posts, to: unique, on: Q.eq(posts.writer, unique.id) })
const indexed = Table.make("i", { id: Column.int() })
const index = indexed.pipe(Index.make((t: typeof indexed) => t.id).pipe(Pg.Index.uniqueIndex))
Relation.checkedOne({ from: posts, to: index, on: Q.eq(posts.writer, index.id) })
const conditionalIndex = Table.make("i", { id: Column.int() }).pipe(
  Table.option({ kind: "index", columns: ["id"], unique: true, predicate: Q.literal(true) })
)
const customIndex = Table.make("custom", { label: Column.text() }).pipe(
  Table.option({ kind: "index", unique: true, keys: [{ kind: "column", column: "label", collation: "C" }] })
)
const labels = Table.make("labels", { label: Column.text() })
// @ts-expect-error A custom collation need not match ordinary equality.
Relation.checkedOne({ from: labels, to: customIndex, on: Q.eq(labels.label, customIndex.label) })
const deferredKey = indexed.pipe(Unique.make((t: typeof indexed) => t.id).pipe(Pg.Unique.deferrable))
// @ts-expect-error Partial index coverage alone cannot establish a whole-table key.
Relation.checkedOne({ from: posts, to: conditionalIndex, on: Q.eq(posts.writer, conditionalIndex.id) })
// @ts-expect-error A deferred unique key can have duplicates until commit.
Relation.checkedOne({ from: posts, to: deferredKey, on: Q.eq(posts.writer, deferredKey.id) })
// @ts-expect-error Not every key member is constrained.
Relation.checkedOne({ from: member, to: team, on: id })
// @ts-expect-error Duplicate comparisons on the same member still miss org.
Relation.checkedOne({ from: member, to: team, on: Q.and(id, id) })
// @ts-expect-error Disjunction can select multiple rows.
Relation.checkedOne({ from: member, to: team, on: Q.or(id, org) })
// @ts-expect-error The equality must connect the local and remote columns.
Relation.checkedOne({ from: member, to: team, on: Q.and(id, Q.eq(team.org, team.id)) })
// @ts-expect-error A target operand wrapped in arithmetic may collapse different keys.
Relation.checkedOne({ from: posts, to: author, on: Q.eq(posts.author, Q.multiply(author.id, 0)) })
// @ts-expect-error Range matches cannot establish uniqueness.
Relation.checkedOne({ from: posts, to: author, on: Q.gt(posts.author, author.id) })
// @ts-expect-error NULL can match multiple rows in a null-safe comparison.
Relation.checkedOne({ from: posts, to: author, on: Q.isNotDistinctFrom(posts.editor, author.code) })
// @ts-expect-error An unrelated table is outside the link.
Relation.checkedOne({ from: posts, to: author, on: Q.and(byId, Q.eq(authors.id, 0)) })
// @ts-expect-error A non-key column can have duplicate matches.
Relation.checkedOne({ from: posts, to: author, on: Q.eq(posts.writer, author.rank) })
declare const coin: boolean
// @ts-expect-error Each branch alone is missing one member.
Relation.checkedOne({ from: member, to: team, on: coin ? id : org })
// @ts-expect-error A dynamic single operand cannot cover both key columns.
Relation.checkedOne({ from: member, to: team, on: Q.eq(member.org, coin ? team.org : team.id) })
// @ts-expect-error An optional conjunct cannot finish the key proof.
Relation.checkedOne({ from: member, to: team, on: Q.and(id, coin ? org : id) })
const plain = Relation.one({ from: posts, to: author, on: Q.eq(posts.writer, author.rank) })
// @ts-expect-error Descriptive cardinality does not assert existence.
plain.required
