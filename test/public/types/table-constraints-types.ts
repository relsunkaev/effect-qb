import * as S from "effect/Schema"
import { Casing, Check, Column as C, ForeignKey, Index, PrimaryKey, Query as Q, Table as T, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"

const app = Pg.Schema.make("app")
const fields = { id: C.int(), team: C.int(), slug: C.text() }
const parent = T.make("parent", fields).pipe(PrimaryKey.make(t => [t.id, t.team]))
const alias = T.alias(parent, "p")
const child = T.make("child", fields)
const other = T.make("other", fields)
const scoped = app.table("parent", fields)
const mixed = { pg: Pg.Column.int2(), my: My.Column.custom(S.String, My.Type.tinytext()) }

// @ts-expect-error empty field map
T.make("empty", {})
// @ts-expect-error empty field map
T.Class<object>("empty")({})
// @ts-expect-error empty field map
app.table("empty", {})
// @ts-expect-error PostgreSQL and MySQL cannot define one table
T.make("mixed", mixed)
// @ts-expect-error mixed class fields
T.Class<object>("mixed")(mixed)
T.make("compatible", { ...fields, pg: Pg.Column.int2() })
declare const dynamic: Record<string, ReturnType<typeof C.int>>
T.make("dynamic", dynamic)

const inlinePrimary = T.make("inline_pk", { id: C.int().pipe(C.primaryKey), role: C.text() })
const namedInline = inlinePrimary.pipe(
  Check.make("has_role", t => Q.neq(t.role, ""))
).pipe(
  PrimaryKey.make(t => t.id, PrimaryKey.named("inline_pk_pkey")),
  Unique.make(t => t.role)
)
type Exact<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T
type NamedArbiter = Extract<typeof namedInline[typeof T.TypeId]["conflictArbiters"][number], { columns: readonly ["id"] }>
type NamedKey = Assert<Exact<NamedArbiter["name"], "inline_pk_pkey" | undefined>>
type NoAnonymous = Assert<Exact<Extract<NamedArbiter, { readonly name?: undefined }>, never>>
type Update = Assert<Exact<keyof T.UpdateOf<typeof namedInline>, "role">>
Q.upsert(namedInline, { id: 1, role: "admin" }, "id")
// @ts-expect-error an inline primary key can only acquire a name once
namedInline.pipe(PrimaryKey.make(t => t.id, PrimaryKey.named("second_name")))
// @ts-expect-error an unnamed repeat does not name the inline key
inlinePrimary.pipe(PrimaryKey.make(t => t.id))
// @ts-expect-error a name does not change the key's scope
inlinePrimary.pipe(PrimaryKey.make(t => t.id, PrimaryKey.named("different_scope"), Pg.PrimaryKey.deferrable))
// @ts-expect-error a name cannot move the key to a new column
inlinePrimary.pipe(PrimaryKey.make(t => t.role, PrimaryKey.named("other_column")))
const casedComposite = parent.pipe(Casing.withCasing("snake_case"))
type CasedPrimaryKey = Assert<Exact<typeof casedComposite[typeof T.TypeId]["primaryKey"][number], "id" | "team">>

// An unannotated reusable selector still installs a key, even when its
// exact columns are unknown until the callback runs.
const detached = PrimaryKey.make(t => t.id)
const afterDetached = child.pipe(detached)
// @ts-expect-error a second application would declare another key
afterDetached.pipe(detached)
// @ts-expect-error a contextually typed selector cannot replace the detached key
afterDetached.pipe(PrimaryKey.make(t => t.team))

// @ts-expect-error an inline primary key is a complete declaration
T.make("many", { a: C.int().pipe(C.primaryKey), b: C.int().pipe(C.primaryKey) })
// @ts-expect-error a table cannot acquire another primary key later
T.primaryKey(parent, parent.slug)
// @ts-expect-error inline and table-level keys cannot be combined
T.make("inline", { ...fields, pk: C.int().pipe(C.primaryKey) }).pipe(PrimaryKey.make(t => t.slug))
// @ts-expect-error each option in one pipe sees earlier declarations
child.pipe(PrimaryKey.make(t => t.id), PrimaryKey.make(t => t.team))
// @ts-expect-error schema builders also have one primary key
app.table("members", fields, PrimaryKey.make(t => t.id), PrimaryKey.make(t => t.team))
// @ts-expect-error repeated primary key column
T.primaryKey(child, [child.id, child.id])
// @ts-expect-error repeated unique column
T.unique(child, [child.id, child.id])
// @ts-expect-error duplicate selector
child.pipe(Unique.make(t => [t.id, t.id]))
// @ts-expect-error local key columns must be distinct
T.foreignKey(child, [child.id, child.id], () => [parent.id, parent.team])
// @ts-expect-error aliases of the same physical target column still repeat it
T.foreignKey(child, [child.id, child.team], () => [parent.id, alias.id])
// @ts-expect-error raw key columns must be distinct
T.option({ kind: "unique", columns: ["id", "id"] })
// @ts-expect-error raw referenced columns must be distinct
T.option({ kind: "foreignKey", columns: ["id", "team"], references: () => ({ tableName: "parent", columns: ["id", "id"] as const }) })

const named = child.pipe(Unique.make((t: typeof child) => t.slug).pipe(Unique.named("same")))
// @ts-expect-error the same table already declares this constraint
named.pipe(Check.make("same", Q.literal(true)))
// @ts-expect-error names are shared within a pipe
child.pipe(Check.make("one", Q.literal(true)), Check.make("one", Q.literal(false)))
// @ts-expect-error inline constraint names also participate
T.make("inline", { id: C.int().pipe(C.unique.options({ name: "same" })) }).pipe(Check.make("same", Q.literal(true)))
// @ts-expect-error two inline constraints cannot share a name
T.make("dupes", { a: C.int().pipe(C.unique.options({ name: "u" })), b: C.int().pipe(C.unique.options({ name: "u" })) })
const mixedNames = C.int().pipe(C.unique.options({ name: "u" }), Pg.Column.foreignKey({ target: () => parent.id, name: "u" }))
// @ts-expect-error two constraints on the same column also collide
T.make("same_column", { mixedNames })
const namedIndex = C.int().pipe(Pg.Column.index({ name: "idx" }), C.nullable)
// @ts-expect-error index names are unique within a table
T.make("index_names", { a: namedIndex, b: namedIndex })
const inlineIndexed = T.make("with_index", { a: namedIndex, id: C.int() })
// @ts-expect-error later index duplicates an inline name
inlineIndexed.pipe(Index.make(t => t.id).pipe(Index.named("idx")))
inlineIndexed.pipe(Check.make("idx", Q.literal(true)))
child.pipe(Check.make("one", Q.literal(true)), Check.make("two", Q.literal(false)))
child.pipe(Index.make(t => t.id).pipe(Index.named("same")), Check.make("same", Q.literal(true)))

// @ts-expect-error storage types must match
T.foreignKey(child, child.id, () => parent.slug)
// @ts-expect-error a positional mismatch on the second pair
T.foreignKey(child, [child.id, child.team], () => [parent.id, parent.slug])
// @ts-expect-error constraints hold through selector-style options
child.pipe(ForeignKey.make(t => t.id, () => parent.slug))
// @ts-expect-error target columns must come from one table
T.foreignKey(child, [child.id, child.team], () => [parent.id, other.team])
// @ts-expect-error same table name in another schema is still a separate owner
T.foreignKey(child, [child.id, child.team], () => [parent.id, scoped.team])
// @ts-expect-error mismatched arity at the raw constructor
T.option({ kind: "foreignKey", columns: ["id", "team"], references: () => ({ tableName: "parent", columns: ["id"] }) })
// @ts-expect-error mismatched arity for the regular helper
T.foreignKey(child, [child.id, child.team], () => parent.id)
T.foreignKey(child, [child.id, child.team], () => [parent.id, alias.team])
T.foreignKey(child, child.id, () => parent.id)
const numeric = T.make("numeric", { n: C.text().pipe(C.schema(S.NumberFromString)) })
T.foreignKey(child, child.slug, () => numeric.n)
const dialectTarget = T.make("mysql_key", { code: My.Column.custom(S.String, My.Type.tinytext()) })
// @ts-expect-error unrelated storage types are not interchangeable despite a shared string result
T.foreignKey(child, child.slug, () => dialectTarget.code)
const count = app.domain("count", C.int())
const compatible = app.table("compatible", {
  large: Pg.Column.int8(), small: Pg.Column.int2(), counter: count.column(), title: C.varchar(16)
})
T.foreignKey(compatible, [compatible.large, compatible.counter, compatible.title], () => [child.id, child.team, child.slug])
Pg.Column.int2().pipe(C.references(() => compatible.large))
C.int().pipe(C.references(() => compatible.counter))
const storage = T.make("storage", {
  int: C.int(), bigint: C.bigint(), amount: C.number(), real: C.real(),
  date: C.date(), utc: Pg.Column.timestamptz(), time: C.time(), offset: Pg.Column.timetz(),
  name: Pg.Column.name(), title: C.char(8), data: Pg.Column.bytea()
})
C.bigint().pipe(C.references(() => storage.int))
C.int().pipe(C.references(() => storage.amount))
C.date().pipe(C.references(() => storage.utc))
C.text().pipe(C.references(() => storage.name))
C.blob().pipe(C.references(() => storage.data))
T.foreignKey(storage, [storage.int, storage.amount, storage.time], () => [storage.amount, storage.real, storage.offset])
// @ts-expect-error PostgreSQL cannot use numeric as a referencing type for an integer key
C.number().pipe(C.references(() => storage.bigint))
// @ts-expect-error a timetz column cannot reference a time key
T.foreignKey(storage, storage.offset, () => storage.time)
// @ts-expect-error the named type casts to text but cannot reference a fixed CHAR key
T.foreignKey(storage, storage.name, () => storage.title)
// @ts-expect-error a domain's base type is still checked
T.foreignKey(compatible, compatible.counter, () => child.slug)

// @ts-expect-error deferred requires deferrable
T.option({ kind: "unique", columns: ["id"], initiallyDeferred: true })
// @ts-expect-error contradictory flags
T.option({ kind: "primaryKey", columns: ["id"], initiallyDeferred: true, deferrable: false })
// @ts-expect-error same rule on inline unique constraints
C.int().pipe(Pg.Column.unique.options({ initiallyDeferred: true }))
// @ts-expect-error same rule on inline foreign keys
C.int().pipe(Pg.Column.foreignKey({ target: () => parent.id, initiallyDeferred: true }))
T.option({ kind: "unique", columns: ["id"], initiallyDeferred: true, deferrable: true })

// Opt-in PostgreSQL checks require an entire key. Column order can differ.
T.foreignKey(child, [child.id, child.team], Pg.ForeignKey.references(parent, t => [t.team, t.id]))
// @ts-expect-error a proper subset of a composite key is insufficient
Pg.ForeignKey.references(parent, t => t.id)
// @ts-expect-error non-key target
Pg.ForeignKey.references(other, t => t.id)
Pg.ForeignKey.references(other, t => t.id, { key: "external" })
const deferred = child.pipe(Unique.make((t: typeof child) => t.id).pipe(Pg.Unique.deferrable))
const indexed = child.pipe(Index.make((t: typeof child) => t.id).pipe(Pg.Index.uniqueIndex))
const partial = child.pipe(T.option({ kind: "index", columns: ["id"], unique: true, predicate: Q.literal(true) }))
// @ts-expect-error deferred uniqueness cannot support a PostgreSQL reference
Pg.ForeignKey.references(deferred, t => t.id)
// @ts-expect-error a partial unique index is insufficient
Pg.ForeignKey.references(partial, t => t.id)
Pg.ForeignKey.references(indexed, t => t.id)
const explicitUnique = app.table("unique_parent", { id: C.int().pipe(C.unique) })
Pg.ForeignKey.references(explicitUnique, t => t.id)
// @ts-expect-error an external declaration still checks column ownership
Pg.ForeignKey.references(other, () => child.id, { key: "external" })
// @ts-expect-error duplicate members do not make a full key
Pg.ForeignKey.references(parent, t => [t.id, t.id])
const target = T.make("key", { id: C.int().pipe(C.primaryKey) })
C.int().pipe(C.references(Pg.ForeignKey.references(target, t => t.id)))

const actions = T.make("actions", {
  optional: C.int().pipe(C.nullable),
  required: C.int(),
  withDefault: C.int().pipe(C.default(Q.literal(0)))
})
const required = ForeignKey.make((t: typeof actions) => t.required, () => target.id)
const optional = ForeignKey.make((t: typeof actions) => t.optional, () => target.id)
const withDefault = ForeignKey.make((t: typeof actions) => t.withDefault, () => target.id)
actions.pipe(required.pipe(ForeignKey.onDelete("setNull")))
// @ts-expect-error required column
actions.pipe(required.pipe(ForeignKey.onDelete("setNull"), ForeignKey.strictActions))
// @ts-expect-error required column without a default
actions.pipe(required.pipe(ForeignKey.strictActions, ForeignKey.onUpdate("setDefault")))
actions.pipe(optional.pipe(ForeignKey.onDelete("setNull"), ForeignKey.strictActions))
actions.pipe(optional.pipe(ForeignKey.onDelete("setDefault"), ForeignKey.strictActions))
actions.pipe(withDefault.pipe(ForeignKey.onUpdate("setDefault"), ForeignKey.strictActions))

const compositeAction = ForeignKey.make((t: typeof actions) => [t.optional, t.required] as const, () => [parent.id, parent.team] as const)
// @ts-expect-error every member needs to accept the referential action
actions.pipe(compositeAction.pipe(ForeignKey.onDelete("setNull"), ForeignKey.strictActions))
// @ts-expect-error the same rule holds for raw key metadata
actions.pipe(T.option({ kind: "foreignKey", columns: ["required"], strictActions: true, onDelete: "setNull", references: () => ({ tableName: "key", columns: ["id"] }) }))

const names = Pg.Schema.make("names", { casing: { constraints: "snake_case" } })
const cased = names.table("cased", fields)
  .pipe(Check.make("validCode", Q.literal(true)))
// @ts-expect-error stored names collide after casing
cased.pipe(Check.make("valid_code", Q.literal(true)))

const strictInline = C.int().pipe(Pg.Column.foreignKey({ target: () => target.id, strictActions: true, onUpdate: "setNull" }))
// @ts-expect-error a required field cannot accept SET NULL
T.make("required_fk", { strictInline })
T.make("optional_fk", { nullable: strictInline.pipe(C.nullable) })
const policy = Pg.Column.jsonb(S.String).pipe(Pg.Column.checkJsonSchema({ name: "policy" }), C.nullable)
// @ts-expect-error column JSON checks participate in the constraint namespace
T.make("policies", { policy }).pipe(Check.make("policy", Q.literal(true)))
// @ts-expect-error repeated inline JSON check names
T.make("duplicate_policy", { policy, second: policy })
const generatedCheck = Pg.Column.jsonb(S.String).pipe(Pg.Column.checkJsonSchema())
// @ts-expect-error generated check names are physical constraint names
T.make("generated_policy", { data: generatedCheck }).pipe(Check.make("data_json_schema_check", Q.literal(true)))

// @ts-expect-error different option kinds also share the names of physical constraints
names.table("cased_collision", fields, Check.make("validCode", Q.literal(true)), Check.make("valid_code", Q.literal(false)))
// @ts-expect-error a duplicated name across raw options is invalid
app.table("duplicate", fields, T.option({ kind: "unique", columns: ["slug"], name: "same" }), Check.make("same", Q.literal(true)))

// @ts-expect-error the same generated name cannot be installed twice
T.make("two_checks", { data: generatedCheck.pipe(Pg.Column.checkJsonSchema()) })
// @ts-expect-error external uniqueness still requires distinct referenced columns
Pg.ForeignKey.references(other, t => [t.id, t.id], { key: "external" })

// Pull installs self-referential keys after declaring a named primary key.
let people = T.make("people", {
  id: C.int(), parent: C.int().pipe(C.nullable)
}).pipe(PrimaryKey.make(t => t.id, PrimaryKey.named("people_pkey")))
const referenced = people.pipe(
  ForeignKey.make(t => t.parent, () => people.id).pipe(ForeignKey.named("people_parent_fkey"))
)
people = referenced
// @ts-expect-error the extended declaration retains the new constraint name
referenced.pipe(Check.make("people_parent_fkey", Q.literal(true)))
// @ts-expect-error the cycle also retains its earlier primary-key name
people.pipe(Check.make("people_pkey", Q.literal(true)))

// Every possible sequence of options must be valid, including both sides of a spread.
declare const choose: boolean
const bySlug = Index.make((t: typeof child) => t.slug)
const indexes = [bySlug]
const pk = PrimaryKey.make((t: typeof child) => t.id)
const positive = Check.make("positive", Q.literal(true))
child.pipe(positive, ...indexes, pk)
child.pipe(bySlug, t => t, positive)
child.pipe(t => t, positive)
child.pipe(positive, t => t)
// @ts-expect-error a callback after a check cannot read an unknown column
child.pipe(positive, t => t.unknownField)
// @ts-expect-error the result of a mixed pipe cannot invent columns either
child.pipe(positive, t => t).unknownField
child.pipe(choose ? positive : bySlug, pk)
// @ts-expect-error two primary keys around a variable number of indexes
child.pipe(pk, ...indexes, PrimaryKey.make(t => t.team))
// @ts-expect-error the same check name appears on both sides of a spread
child.pipe(positive, ...indexes, positive)
// @ts-expect-error a conditional first option can collide with the second
child.pipe(choose ? positive : bySlug, positive)
// @ts-expect-error reversing the conditional must also check every branch
child.pipe(positive, choose ? positive : bySlug)

const localPair = [child.id, child.team] as const
const parentPair = [parent.id, parent.team] as const
const targetPair = choose ? parentPair : [parent.id, parent.slug] as const
T.foreignKey(child, localPair, () => choose ? parentPair : [other.id, other.team] as const)
// @ts-expect-error one possible target encodes the second field as text
T.foreignKey(child, localPair, () => targetPair)
// @ts-expect-error selectors validate every possible target too
child.pipe(ForeignKey.make(t => [t.id, t.team], () => targetPair))
// @ts-expect-error the same check applies when the local tuple is conditional
T.foreignKey(child, choose ? localPair : [child.id, child.slug] as const, () => parentPair)
