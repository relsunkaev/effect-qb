import * as Schema from "effect/Schema"
import { Column, Function as F, Json, Projection, Query as Q, Table } from "effect-qb"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const parents = Table.make("parents", { id: Column.int() })
const children = Table.make("children", { id: Column.int(), data: Column.json(Schema.Struct({ label: Schema.String })) })
const ids = Q.select({ id: parents.id }).pipe(Q.from(parents), Q.where(Q.eq(parents.id, children.id)))
const total = Q.select({ n: F.count(parents.id) }).pipe(Q.from(parents), Q.where(Q.eq(parents.id, children.id)))
const query = Q.select({
  id: children.id,
  label: children.data.label.pipe(Json.text),
  hasKey: Json.hasKey(Json.buildObject({ id: children.id }), "id"),
  missing: Q.neq(Q.isNull(children.id), true),
  small: Q.lt(F.coalesce(children.id, 0), 3),
  strict: Q.gt(children.id, 3),
  distinct: Q.isDistinctFrom(children.id, 1),
  same: Q.isNotDistinctFrom(children.id, 1),
  exists: Q.exists(ids),
  total: Q.scalar(total),
  member: Q.inSubquery(children.id, ids),
  any: Q.compareAny(children.id, ids, "eq"),
  all: Q.compareAll(children.id, ids, "eq"),
  excluded: Q.notIn(parents.id, children.id, parents.id),
  between: Q.between(parents.id, 2, children.id)
}).pipe(Q.from(parents), Q.leftJoin(children, Q.eq(parents.id, children.id)))

const absent = query.pipe(Q.where(Q.isNull(children.id)))
const compiled = Projection.compile(absent)
type Row = typeof compiled.schema.Type
type Id = Expect<Equal<Row["id"], null>>
type Label = Expect<Equal<Row["label"], null>>
type HasKey = Expect<Equal<Row["hasKey"], boolean>>
type Missing = Expect<Equal<Row["missing"], boolean>>
type Small = Expect<Equal<Row["small"], boolean>>
type Strict = Expect<Equal<Row["strict"], null>>
type Distinct = Expect<Equal<Row["distinct"], boolean>>
type Same = Expect<Equal<Row["same"], boolean>>
type Exists = Expect<Equal<Row["exists"], boolean>>
type Total = Expect<Equal<Row["total"], Q.ResultRow<typeof total>["n"] | null>>
type Member = Expect<Equal<Row["member"], boolean | null>>
type Any = Expect<Equal<Row["any"], boolean | null>>
type All = Expect<Equal<Row["all"], boolean | null>>
type Excluded = Expect<Equal<Row["excluded"], boolean | null>>
type Between = Expect<Equal<Row["between"], boolean | null>>
type Optional = Expect<Equal<Q.ResultRow<typeof query>["strict"], boolean | null>>
