import * as Schema from "effect/Schema"
import { Cast, Column, Query, Scalar, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Trigram from "effect-qb/postgres/trigram"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const token = Pg.Type.define({ name: "search.token", schema: Schema.NumberFromString })
const docs = Table.make("docs", {
  id: Column.int(),
  title: Column.text(),
  tags: Column.varchar().pipe(Column.nullable),
  key: token.column()
})
const parse = Pg.Function.define({ name: "tokenize", parameters: [Type.text()], returns: token, nullability: "propagate" })
const near = Pg.Operator.binary({ operator: "<->", left: token, right: token, result: Pg.Type.float8(), nullability: "propagate" })
const best = Pg.Function.defineAggregate({ name: "max", parameters: [Pg.Type.float4()], returns: Pg.Type.float4() })
const score = Trigram.similarity(docs.title, "test")
const maxScore = best(score)
const aggregate: "aggregate" = null! as Scalar.KindOf<typeof maxScore>
const source: "docs" = null! as Scalar.DependenciesOf<typeof score>

const search = Query.select({
  score, optional: Trigram.wordSimilarity(docs.tags, "word"),
  exact: Trigram.matches(docs.title, "test"),
  distance: near(docs.key, 2), key: parse(docs.title),
  missing: near(null, 2), cast: Cast.to(docs.title, token)
}).pipe(Query.from(docs), Query.where(Trigram.matches(docs.title, "word")))
Pg.Renderer.make().render(search)
const result: Query.ResultRow<typeof search> = {
  score: 0.1, optional: null, exact: true, distance: 1, key: 5, missing: null, cast: 42
}
const projected: {
  score: number; optional: number | null; exact: boolean; distance: number; key: number; missing: null; cast: number
} = result
// @ts-expect-error Non-null arguments preserve a non-null result.
const nullScore: typeof result.score = null
// @ts-expect-error Returned custom values are decoded through the codec.
const badKey: typeof result.key = "42"
// @ts-expect-error Explicit cast to a defined type also uses the codec.
const badCast: typeof result.cast = "42"
// @ts-expect-error Required source is retained through a nested aggregate.
Pg.Renderer.make().render(Query.select({ maxScore }))
// @ts-expect-error Aggregate expressions require grouping ordinary column selections.
Pg.Renderer.make().render(Query.select({ title: docs.title, maxScore }).pipe(Query.from(docs)))
Pg.Renderer.make().render(Query.select({ maxScore }).pipe(Query.from(docs)))
// @ts-expect-error PostgreSQL calls are not portable even with all literal operands.
My.Renderer.make().render(Query.select({ title: Trigram.distance("a", "b") }))
// @ts-expect-error Mixing SQL dialects is invalid.
Trigram.similarity(Query.column("name", Sq.Type.clob()), "term")
// @ts-expect-error Operators reject SQL type mismatches.
near(docs.id, 1)
// @ts-expect-error The literal must match the decoded type.
near(docs.key, "1")
// @ts-expect-error Functions require every argument.
Trigram.matches(docs.title)
// @ts-expect-error Functions reject extra arguments.
parse("a", "b")
// @ts-expect-error A scalar aggregate cannot contain another aggregate.
best(maxScore)
// @ts-expect-error A numeric expression cannot be passed to a text parameter.
parse(docs.id)
// @ts-expect-error Foreign dialect types cannot define the return type.
Pg.Function.define({ name: "bad", parameters: [], returns: My.Type.tinytext() })
// @ts-expect-error Empty type names are invalid.
Pg.Type.define({ name: "", schema: Schema.String })
// @ts-expect-error Empty function names are invalid.
Pg.Function.define({ name: "", parameters: [], returns: Type.text() })
// @ts-expect-error Empty operator names are invalid.
Pg.Operator.binary({ operator: "", left: token, right: token, result: token })

void [aggregate, source, projected, nullScore, badKey, badCast]

const authors = Table.make("authors", { id: Column.int(), displayName: Column.text() })
const joined = Query.select({ id: docs.id, author: Trigram.similarity(authors.displayName, "Ed") }).pipe(
  Query.from(docs), Query.leftJoin(authors, Query.eq(docs.id, authors.id))
)
const unassigned: Query.ResultRow<typeof joined> = { id: 4, author: null }
// @ts-expect-error An optional join makes a propagating routine nullable.
const alwaysPresent: number = unassigned.author
const withAuthor = joined.pipe(Query.where(Query.isNotNull(authors.displayName)))
const present: number = (null! as Query.ResultRow<typeof withAuthor>).author

declare const titleOrFallback: typeof docs.title | string
const conditional = Trigram.matches(titleOrFallback, "test")
// @ts-expect-error An expression or literal still depends on every possible source.
Pg.Renderer.make().render(Query.select({ conditional }))
void [unassigned, alwaysPresent, present]
