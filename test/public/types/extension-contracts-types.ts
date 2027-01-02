import * as Schema from "effect/Schema"
import { Cast, Column, Query, Scalar, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Vector from "effect-qb/postgres/vector"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Citext from "effect-qb/postgres/citext"
import * as Ltree from "effect-qb/postgres/ltree"
import * as FullText from "effect-qb/postgres/full-text"

const current = Pg.Extension.install({ name: "tokens", schema: "Index Data", version: "2.1" })
const old = Pg.Extension.install({ name: "tokens", schema: "Index Data", version: "1.0" })
const moved = Pg.Extension.install({ name: "tokens", schema: "other", version: "2.1" })
const token = current.type({ name: "token", schema: Schema.NumberFromString })
const expired = old.type({ name: "token", schema: Schema.NumberFromString })
const other = moved.type({ name: "token", schema: Schema.NumberFromString })
const unrelated = Pg.Type.define({ name: '"Index Data".token', schema: Schema.NumberFromString, extension: "words" })
const rows = Table.make("tokens", { key: token.column(), old: expired.column(), other: other.column(), alias: unrelated.column() })
const opclass = current.operatorClass({ name: "token_ops", method: "btree", input: token })
const opName: '"Index Data".token_ops' = opclass.name
const opVersion: "2.1" = opclass.input.extensionVersion
const vectorExtension: "vector" = Vector.type().extension
const op = Pg.Operator.binary({
  ...current.declaration, operator: "#=", left: token, right: token, result: Type.boolean(), volatility: "immutable"
})
const signature = { name: "parse", parameters: [token], returns: token } as const
const parse = Pg.Function.define({
  ...current.declaration, ...signature, supportedVersions: ["2.0", "2.1"], volatility: "immutable", nullability: "propagate"
})
const count = Pg.Function.defineAggregate({
  ...current.declaration, name: "num_tokens", parameters: [token], returns: Pg.Type.int4(), returnsSet: false
})
const key: number = null! as Scalar.RuntimeOf<ReturnType<typeof parse>>
const result = Query.select({ score: op(parse(rows.key), 42) }).pipe(Query.from(rows))
const used: readonly "tokens"[] = Query.analyze(result).extensions
const builtins = Query.select({ trigram: Trigram.similarity("ab", "abc"), case: Citext.eq("A", "a"), tree: Ltree.path("a") })
const required = Query.analyze(builtins).extensions
const extensions: readonly ("pg_trgm" | "citext" | "ltree")[] = required
const expected: typeof required = ["citext", "ltree", "pg_trgm"]
current.operatorClass({ name: "text_ops", method: "gist", input: Type.text() })
current.operatorClass({ name: "vector_ops", method: "hnsw", input: Vector.type() })
const vectors = Pg.Extension.install({ name: "vector", schema: "ann", version: "0.8" })
vectors.operatorClass({ name: "vector_ip_ops", method: "hnsw", input: Vector.make("ann").type() })
// @ts-expect-error a qualified vector must be from the declared installation
vectors.operatorClass({ name: "vector_ip_ops", method: "hnsw", input: Vector.make("other").type() })
const search = Pg.Extension.install({ name: "search", schema: "app", version: "1" })
const rank = Pg.Function.define({
  ...search.declaration, name: "rank", parameters: [Pg.Type.tsvector()], returns: Pg.Type.float4(), volatility: "immutable"
})
rank(FullText.toVector("simple", "document"))
// @ts-expect-error PostgreSQL text search patterns and vectors have different SQL types
rank(FullText.toQuery("simple", "document"))
op(1, null)
count(rows.key)
// @ts-expect-error same SQL spelling, different extension owner
parse(rows.alias)
// @ts-expect-error same SQL spelling, incompatible extension release
parse(rows.old)
// @ts-expect-error the SQL installation schema differs
op(rows.key, rows.other)
// @ts-expect-error aggregates validate extension versions too
count(rows.old)
// @ts-expect-error an operator class must match the installation of its declared type
current.operatorClass({ name: "token_ops", method: "btree", input: expired })
// @ts-expect-error this extension release does not provide the overload
Pg.Function.define({ ...current.declaration, ...signature, supportedVersions: ["2.0"] })
// @ts-expect-error operator result from another release
Pg.Operator.binary({ ...current.declaration, operator: "#=", left: token, right: token, result: expired })
// @ts-expect-error parameter from a different installation
Pg.Function.define({ ...moved.declaration, ...signature })
// @ts-expect-error an aggregate cannot return a set
Pg.Function.defineAggregate({ ...signature, returnsSet: true })
const setReturning = { ...signature, returnsSet: true } as const
// @ts-expect-error returning a set requires a row source
Pg.Function.define(setReturning)
// @ts-expect-error the version needs an installation
Pg.Function.define({ ...signature, extensionVersion: "2.1" })
// @ts-expect-error empty version labels cannot identify a release
Pg.Extension.install({ name: "tokens", schema: "app", version: "" })

const volatile = Pg.Function.define({ name: "random", parameters: [], returns: Pg.Type.int4(), volatility: "volatile" })
const immutable = Pg.Function.define({ name: "answer", parameters: [], returns: Pg.Type.int4(), volatility: "immutable" })
Table.make("answers", { n: Column.int().pipe(Column.generated(immutable())) })
// @ts-expect-error a generated value may not call a volatile function
Table.make("random", { n: Column.int().pipe(Column.generated(volatile())) })

const sample = Pg.Function.define({
  ...current.declaration, name: "sample", parameters: [], returns: Pg.Type.int4(), readOnly: true, nullability: "never"
})
const compare = Pg.Operator.binary({
  ...current.declaration, operator: "#=", left: Pg.Type.int4(), right: Pg.Type.int4(), result: Type.boolean()
})
Query.select({ sample: sample(), same: compare(1, 2) })
Column.int().pipe(Column.default(sample()))
// @ts-expect-error read-only routines need explicit immutability to generate a column
Column.int().pipe(Column.generated(sample()))
// @ts-expect-error wrapping the call in arithmetic cannot establish immutability
Table.option({ kind: "index", keys: [{ kind: "expression", expression: Query.add(sample(), 1) }] })
// @ts-expect-error a partial index also requires an immutable operator
Pg.Column.index({ predicate: compare(1, 2) })
Pg.Column.index({ predicate: op(1, 2) })
declare const volatility: "stable" | "immutable"
const uncertain = Pg.Function.define({ name: "uncertain", parameters: [], returns: Pg.Type.int4(), volatility })
// @ts-expect-error an uncertain volatility category cannot guarantee immutability
Column.int().pipe(Column.generated(uncertain()))
// @ts-expect-error an opaque function name has no immutability declaration either
Pg.Column.index({ predicate: Query.isNotNull(Pg.Function.call("hidden", 1)) })

declare const optional: { volatility?: "immutable"; readOnly?: true; nullability?: "never" }
const settings = { name: "sample", parameters: [], returns: Pg.Type.int4(), ...optional } as const
const dynamic = Pg.Function.define(settings)
const aggregate = Pg.Function.defineAggregate(settings)
const operator = Pg.Operator.binary({ operator: "#=", left: token, right: token, result: Type.boolean(), ...optional })
const calls = Query.select({ n: dynamic(), same: operator(1, 2) })
const totals = Query.select({ n: aggregate() })
const nullable: Query.ResultRow<typeof calls> = { n: null, same: null }
const empty: Query.ResultRow<typeof totals> = { n: null }
const reader = Pg.Executor.make().pipe(Pg.Executor.readOnly)
reader.execute(Query.select({ n: sample() }))
// @ts-expect-error optional read-only settings cannot authorize a routine
reader.execute(calls)
// @ts-expect-error aggregates have the same conservative default
reader.execute(totals)
// @ts-expect-error optional volatility might be missing at runtime
Column.int().pipe(Column.generated(dynamic()))
// @ts-expect-error an operator also needs a definite declaration
Pg.Column.index({ predicate: operator(1, 2) })

declare const flag: boolean
const base = { name: "sample", parameters: [], returns: Pg.Type.int4() } as const
const mixed = flag
  ? { readOnly: true, volatility: "immutable", nullability: "never" } as const
  : { readOnly: false, volatility: "stable", nullability: "maybe" } as const
const choose = Pg.Function.define({ ...base, ...mixed })
const sum = Pg.Function.defineAggregate({ ...base, ...mixed })
const equal = Pg.Operator.binary({ operator: "#=", left: token, right: token, result: Type.boolean(), ...mixed })
const chosen = Query.select({ n: choose(), same: equal(1, 2) })
const possibleNulls: Query.ResultRow<typeof chosen> = { n: null, same: null }
// @ts-expect-error a conditional spread can select a writing routine
reader.execute(chosen)
// @ts-expect-error a conditional aggregate can also write
reader.execute(Query.select({ n: sum() }))
// @ts-expect-error a stable branch prevents use in generated columns
Column.int().pipe(Column.generated(choose()))
const annotated = { ...base, readOnly: true, description: "sample" } as const
reader.execute(Query.select({ n: Pg.Function.define(annotated)() }))
const disjoint = flag ? annotated : { ...base, volatility: "immutable" } as const
const either = Pg.Function.define(disjoint)
// @ts-expect-error one branch omits the read-only declaration
reader.execute(Query.select({ n: either() }))
// @ts-expect-error fresh literals still reject misspelled flags
Pg.Function.define({ ...base, readOny: true })

Table.make("scores", { n: Pg.Column.float4().pipe(Column.generated(Trigram.similarity("cat", "cats"))) })
// @ts-expect-error a trigram threshold depends on the current session's settings
Table.make("threshold", { n: Column.boolean().pipe(Column.generated(Trigram.matches("cat", "cats"))) })

const value = Pg.Type.checked({ name: "app.decoded", schema: Schema.NumberFromString, storage: Type.text() })
const encoded = Pg.Type.checked({ name: "app.int", schema: Schema.Number, storage: Pg.Type.int4(), wire: Schema.NumberFromString })
const wire: typeof Schema.NumberFromString = encoded.wire
const storage = {
  family: "distance", runtime: "number", compareGroup: "distance",
  castTargets: ["text"], implicitTargets: ["text"], traits: { ordered: true }
} as const
const length = Pg.Type.checked({ name: "app.distance", schema: Schema.Number, storage })
const metrics = Table.make("metrics", { score: length.column(), raw: encoded.column(), decoded: value.column() })
const family: "distance" = null! as Scalar.DbTypeOf<typeof metrics.score>["family"]
Query.insert(metrics, { score: 3, raw: 4, decoded: 5 })
Cast.to(metrics.score, Type.text())
Query.eq(metrics.score, metrics.score)
// @ts-expect-error decimal text is encoded, not a decoded input
Query.insert(metrics, { score: 3, raw: 4, decoded: "5" })
// @ts-expect-error Boolean casts were not declared by the distance type
Cast.to(metrics.score, Type.boolean())
// @ts-expect-error the codec encodes text while SQL storage requires numbers
Pg.Type.checked({ name: "bad", schema: Schema.NumberFromString, storage })
// @ts-expect-error a Boolean SQL family has a Boolean representation
Pg.Type.checked({ name: "bad", schema: Schema.Number, storage: { ...storage, family: "boolean", compareGroup: "boolean" } })
// @ts-expect-error a known SQL family has a declared comparison group
Pg.Type.checked({ name: "bad", schema: Schema.Number, storage: { ...storage, family: "numeric" } })
// @ts-expect-error implicit conversions must also be legal explicit casts
Pg.Type.checked({ name: "bad", schema: Schema.Number, storage: { ...storage, implicitTargets: ["boolean"] } })
// @ts-expect-error wire codec must decode to the stored side of the value codec
Pg.Type.checked({ name: "bad", schema: Schema.NumberFromString, storage: Type.text(), wire: Schema.NumberFromString })
void [opName, opVersion, vectorExtension, key, used, extensions, family, wire, expected]
