import { Column, Query as Q, Table, Type } from "effect-qb"
import * as Schema from "effect/Schema"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const users = Table.make("authors", {
  id: Column.int(),
  name: Column.text(),
  score: Column.int().pipe(Column.nullable),
  minimum: Column.int().pipe(Column.nullable),
  status: Column.custom(Schema.Literals(["active", "inactive"]), Type.text()).pipe(Column.nullable, Column.exactStringEquality)
})
const posts = Table.make("posts", { id: Column.int() })
const base = Q.select({
  score: users.score, minimum: users.minimum, status: users.status
}).pipe(Q.from(users))

// Both outcomes of a strict comparison require present operands.
const negated = base.pipe(Q.where(Q.not(Q.gt(users.score, 1))))
type Negated = Expect<Equal<Q.ResultRow<typeof negated>["score"], number>>
const equal = base.pipe(Q.where(Q.not(Q.neq(users.score, users.minimum))))
type BothPresent = Expect<Equal<Q.ResultRow<typeof equal>["score" | "minimum"], number>>
const outside = base.pipe(Q.where(Q.or(Q.lt(users.score, 0), Q.gt(users.score, 1))))
type Outside = Expect<Equal<Q.ResultRow<typeof outside>["score"], number>>
const inside = base.pipe(Q.where(Q.between(users.score, users.minimum, 10)))
type Inside = Expect<Equal<Q.ResultRow<typeof inside>["score" | "minimum"], number>>
// NOT BETWEEN is also true when score > 10 and the lower bound is NULL.
const notBetween = base.pipe(Q.where(Q.not(Q.between(users.score, users.minimum, 10))))
type NotBetween = Expect<Equal<Q.ResultRow<typeof notBetween>["score"], number>>
type MaybeBound = Expect<Equal<Q.ResultRow<typeof notBetween>["minimum"], number | null>>
const alwaysUnknown = Q.select({
  rank: Q.case().when(Q.gt(users.score, users.minimum), 1).else(0)
}).pipe(Q.from(users), Q.where(Q.isNull(users.score)))
type AlwaysUnknown = Expect<Equal<Q.ResultRow<typeof alwaysUnknown>["rank"], 0>>
const negatedNotIn = base.pipe(Q.where(Q.not(Q.notIn(users.score, 1, 5))))
type NegatedNotIn = Expect<Equal<Q.ResultRow<typeof negatedNotIn>["score"], 1 | 5>>

// A missing post is distinct from a non-null value.
const distinct = Q.select({ author: users.id, post: posts.id }).pipe(
  Q.from(users), Q.leftJoin(posts, Q.eq(users.id, posts.id)),
  Q.where(Q.isDistinctFrom(posts.id, 3))
)
type Distinct = Expect<Equal<Q.ResultRow<typeof distinct>["post"], number | null>>
const matches = base.pipe(Q.where(Q.isNotDistinctFrom(users.status, "active")))
const reversed = base.pipe(Q.where(Q.isNotDistinctFrom("active", users.status)))
type Matches = Expect<Equal<Q.ResultRow<typeof matches>["status"], "active">>
type Reversed = Expect<Equal<Q.ResultRow<typeof reversed>["status"], "active">>
const negatedMatch = base.pipe(Q.where(Q.not(Q.isNotDistinctFrom(users.score, 1))))
type NegatedMatch = Expect<Equal<Q.ResultRow<typeof negatedMatch>["score"], number | null>>
const present = base.pipe(Q.where(Q.isDistinctFrom(users.score, null)))
const absent = base.pipe(Q.where(Q.isNotDistinctFrom(null, users.score)))
type Present = Expect<Equal<Q.ResultRow<typeof present>["score"], number>>
type Absent = Expect<Equal<Q.ResultRow<typeof absent>["score"], null>>
// @ts-expect-error ordinary equality with null is still rejected
Q.eq(users.score, null)
// @ts-expect-error null-safe comparison still requires compatible non-null types
Q.isDistinctFrom(users.score, true)

// Neither a non-null assumption nor a dynamic input decides the CASE branch.
declare const value: number
declare const prefix: `name-${string}`
const byNumber = base.pipe(Q.where(Q.isNotDistinctFrom(users.score, value)))
type ByNumber = Expect<Equal<Q.ResultRow<typeof byNumber>["score"], number>>
const choices = Q.select({
  byRange: Q.case().when(Q.gt(users.id, 1), 42).else(90),
  byValue: Q.case().when(Q.eq(users.id, 1), 42).else(90),
  byParameter: Q.case().when(Q.eq(value, 1), 42).else(90),
  byPattern: Q.case().when(Q.eq(users.name, "name-test"), 42).else(90)
}).pipe(
  Q.from(users),
  Q.where(Q.isNotNull(users.id)),
  Q.where(Q.eq(users.id, value)),
  Q.where(Q.eq(users.name, prefix))
)
type ByRange = Expect<Equal<Q.ResultRow<typeof choices>["byRange"], 42 | 90>>
type ByValue = Expect<Equal<Q.ResultRow<typeof choices>["byValue"], 42 | 90>>
type ByParameter = Expect<Equal<Q.ResultRow<typeof choices>["byParameter"], 42 | 90>>
type ByPattern = Expect<Equal<Q.ResultRow<typeof choices>["byPattern"], 42 | 90>>

// Choosing a key or a literal at runtime gives no guarantee for each candidate.
declare const flag: boolean
const key = flag ? users.score : users.minimum
const dynamicKey = base.pipe(Q.where(Q.eq(key, 1)))
type DynamicKey = Expect<Equal<Q.ResultRow<typeof dynamicKey>["score"], number | null>>
const dynamicNull = base.pipe(Q.where(Q.isNull(key)))
type DynamicNull = Expect<Equal<Q.ResultRow<typeof dynamicNull>["score"], number | null>>
const status = flag ? "active" : "inactive"
const dynamicValue = base.pipe(Q.where(Q.neq(users.status, status)))
type DynamicValue = Expect<Equal<Q.ResultRow<typeof dynamicValue>["status"], "active" | "inactive">>
