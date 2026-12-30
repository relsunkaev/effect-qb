import * as Schema from "effect/Schema"
import { Column, Function, Query as Q, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const seed = Q.select({ n: Q.literal(1) })
const sequence = Q.withRecursive(seed, "seq", self => {
  const nextValue: Scalar.RuntimeOf<typeof self.n> = 2
  // @ts-expect-error only fields of the seed are available
  self.other
  return Q.select({ n: Function.add(self.n, 1) }).pipe(Q.from(self), Q.where(Q.lt(self.n, 3)))
})
const read = Q.select({ n: sequence.n }).pipe(Q.from(sequence))
const row: Q.ResultRow<typeof read> = { n: 3 }
// @ts-expect-error the result is numeric
const invalid: Q.ResultRow<typeof read> = { n: "bad" }
Pg.Executor.make().execute(read)
My.Executor.make().execute(read)
Sq.Executor.make().execute(read)

// @ts-expect-error the recursive arm must have the same keys as the seed
Q.withRecursive(seed, "seq", self => Q.select({ wrong: self.n }).pipe(Q.from(self)))
// @ts-expect-error a step with all seed keys plus an extra field is incompatible
Q.withRecursive(seed, "seq", self => Q.select({ n: self.n, extra: self.n }).pipe(Q.from(self)))
// @ts-expect-error the recursive arm cannot change a numeric column to text
Q.withRecursive(seed, "seq", self => Q.select({ n: Q.literal("abc") }).pipe(Q.from(self)))
// @ts-expect-error recursive references need a FROM source
Q.withRecursive(seed, "seq", self => Q.select({ n: self.n }))
// @ts-expect-error aliases must be nonempty
Q.withRecursive(seed, "", self => Q.select({ n: self.n }).pipe(Q.from(self)))

const words = Table.make("words", { label: Column.text() })
const labels = Q.select({ label: words.label }).pipe(Q.from(words))
const more = Q.withRecursive(labels, "more", self =>
  Q.select({ label: self.label }).pipe(Q.from(self), Q.where(Q.regexMatch(self.label, "word")))
)
const result = Q.select({ label: more.label }).pipe(Q.from(more))
const required: Q.RequirementsOf<typeof result> = "regex"
// @ts-expect-error SQLite does not support SQL regex in a recursive branch
Sq.Executor.make().execute(result)

const pgSource = Table.make("pg_data", { n: Pg.Column.int2() })
const mySource = Table.make("my_data", { n: My.Column.custom(Schema.Number, My.Type.tinyint()) })
const pgSeed = Q.select({ n: pgSource.n }).pipe(Q.from(pgSource))
const myStep = Q.select({ n: mySource.n }).pipe(Q.from(mySource))
// @ts-expect-error cannot mix concrete query dialects
Q.withRecursive(pgSeed, "mixed", () => myStep)
