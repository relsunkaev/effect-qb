import * as Schema from "effect/Schema"
import { Check, Column, ForeignKey, Json, PrimaryKey, Query as Q, Statement, Table, Type, Unique } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T

type Capabilities = Assert<Equal<Q.MergeCapabilityTuple<readonly ["read", ..."locking"[]]>, "read" | "locking">>

const items = Table.make("items", {
  id: Column.int().pipe(Column.primaryKey),
  title: Column.text(),
  note: Column.text().pipe(Column.nullable)
})
const others = Table.alias(items, "others")
const ids = Q.select({ id: items.id }).pipe(Q.from(items))
const mysql = My.Renderer.make()
const postgres = Pg.Renderer.make()
const sqlite = Sq.Renderer.make()

const deferred = Table.make("deferred", { id: Column.int(), title: Column.text() }).pipe(
  PrimaryKey.make((table) => table.id).pipe(Pg.PrimaryKey.deferrable),
  Unique.make((table) => table.title).pipe(Pg.Unique.nullsNotDistinct)
)
const deferredDdl = Q.createTable(deferred)
type DeferredFeatures = Assert<Equal<Q.RequirementsOf<typeof deferredDdl>, "deferrablePrimaryKey" | "uniqueNullsNotDistinct">>
postgres.render(deferredDdl)
// @ts-expect-error SQLite cannot declare deferred primary or unique keys
sqlite.render(deferredDdl)
mysql.render(Q.select({ id: deferred.id }).pipe(Q.from(deferred)))
const child = Table.make("child", { parentId: Column.int() }).pipe(
  ForeignKey.make((table) => table.parentId, () => items.id).pipe(Pg.ForeignKey.initiallyDeferred)
)
const childDdl = Q.createTable(child)
type ChildDialects = Assert<Equal<Q.DialectsOf<typeof childDdl>, "postgres" | "sqlite">>
sqlite.render(childDdl)
// @ts-expect-error MySQL cannot defer foreign keys
mysql.render(childDdl)

const plain: Table.InsertOf<typeof items> = { id: 1, title: "word" }
Q.insert(items, plain)
// @ts-expect-error Optional fields must still match the declared column type
Q.insert(items, { id: 1, title: "word", note: 1 })
// @ts-expect-error Required fields cannot be omitted
Q.insert(items, { id: 1 })

const regex = Q.regexMatch(items.title, "regular")
const matching = ids.pipe(Q.where(Q.not(Q.orAll([regex, Q.eq(items.id, 1)]))))
const quantified = ids.pipe(Q.where(Q.compareAny(items.id, matching, "eq")))
type Quantified = Assert<Equal<Q.RequirementsOf<typeof quantified>, "quantifiedComparison" | "regex">>
type ServerOnly = Assert<Equal<Q.DialectsOf<typeof quantified>, "postgres" | "mysql">>
mysql.render(quantified)
// @ts-expect-error SQLite does not support quantified comparisons
sqlite.render(quantified)
// @ts-expect-error The left operand references a missing source
mysql.render(Q.select({ check: Q.compareAll(items.id, ids, "eq") }))
const nested = Q.select({ details: { flags: Json.buildArray(Q.exists(matching)) } })
type JsonRequirements = Assert<Equal<Q.RequirementsOf<typeof nested>, "regex">>
// @ts-expect-error JSON construction retains the subquery predicate
sqlite.render(nested)

const locked = ids.pipe(Q.lock("share"))
const aliased = locked.pipe(Q.as("locked"))
const viaSource = Q.select({ id: aliased.id }).pipe(Q.from(aliased))
type LockBehavior = Assert<Equal<Q.CapabilitiesOfPlan<typeof viaSource>, "read" | "locking">>
type LockFeature = Assert<Equal<Q.RequirementsOf<typeof viaSource>, "rowLocking">>
const lateral = ids.pipe(Q.lateral("lateral_items"))
const joined = ids.pipe(Q.crossJoin(lateral))
type Lateral = Assert<Equal<Q.RequirementsOf<typeof joined>, "lateral">>
// @ts-expect-error SQLite has no lateral source support
sqlite.render(joined)
const full = ids.pipe(Q.fullJoin(others, Q.eq(items.id, others.id)))
type Full = Assert<Equal<Q.DialectsOf<typeof full>, "postgres" | "sqlite">>
// @ts-expect-error FULL JOIN does not become a MySQL operation after aliasing
mysql.render(Q.select({ id: Q.scalar(full) }))
const combined = Q.unionAll(ids, Q.exceptAll(matching, ids))
type SetOptions = Assert<Equal<Q.RequirementsOf<typeof combined>, "regex" | "setAll">>
// @ts-expect-error Both operands must be supported
sqlite.render(combined)
const distinct = ids.pipe(Pg.Query.distinctOn(items.id))
type Distinct = Assert<Equal<Q.RequirementsOf<typeof distinct>, "distinctOn">>
// @ts-expect-error PostgreSQL DISTINCT ON is unsupported on portable MySQL tables
mysql.render(distinct)

const change = Q.update(items, { note: "review" }).pipe(My.Query.ignore, My.Query.orderBy(items.id), My.Query.limit(1))
type MyUpdate = Assert<Equal<Q.RequirementsOf<typeof change>, "mysqlMutationModifier" | "mysqlMutationOrder" | "mysqlMutationLimit">>
mysql.render(change)
// @ts-expect-error Mutation modifiers restrict an otherwise portable update
postgres.render(change)
const merged = Q.merge(items, others, Q.eq(items.id, others.id), { whenMatched: { delete: true } })
type Merge = Assert<Equal<Q.DialectsOf<typeof merged>, "postgres">>
// @ts-expect-error MySQL does not implement MERGE
mysql.render(merged)
const copy = Q.insert(Table.make("copies", { id: Column.int() })).pipe(Q.from(locked))
type Insert = Assert<Equal<Q.CapabilitiesOfPlan<typeof copy>, "write" | "read" | "locking">>
// @ts-expect-error Read-source requirements apply to INSERT SELECT
sqlite.render(copy)

mysql.render(Q.createIndex(items, "id", { ifNotExists: false }))
// @ts-expect-error MySQL cannot create an index conditionally
mysql.render(Q.createIndex(items, "id", { ifNotExists: true }))
// @ts-expect-error MySQL cannot drop an index conditionally
mysql.render(Q.dropIndex(items, "id", { ifExists: true }))
mysql.render(Q.transaction({ readOnly: false }))
// @ts-expect-error MySQL does not accept SET TRANSACTION characteristics inside START TRANSACTION
mysql.render(Q.transaction({ isolationLevel: "serializable" }))
// @ts-expect-error SQLite has no transaction characteristics syntax
sqlite.render(Q.transaction({ readOnly: true }))
// @ts-expect-error SQLite does not support TRUNCATE
sqlite.render(Q.truncate(items))
// @ts-expect-error MySQL has no identity or cascade options on TRUNCATE
mysql.render(Q.truncate(items, { restartIdentity: true, cascade: false }))

declare const flag: boolean
const notes = Q.select({ note: items.note }).pipe(Q.from(items))
const optional = notes.pipe(Q.when(flag, Q.where(Q.isNotNull(items.note))))
const always = notes.pipe(Q.when(true, Q.where(Q.isNotNull(items.note))))
const nullable: Q.ResultRow<typeof optional> = { note: null }
// @ts-expect-error An unconditional filter still narrows the row
const nonNullable: Q.ResultRow<typeof always> = { note: null }
const maybeLock = Q.when(flag, Q.lock("update"))
const conditional = notes.pipe(maybeLock, Q.orderBy(items.note))
type Retained = Assert<Equal<Q.RequirementsOf<typeof conditional>, "rowLocking">>
// @ts-expect-error A possible lock must be supported after further composition
sqlite.render(conditional)
const maybeLockedRead = Statement.make({ id: items.id }, ({ id }) =>
  Q.select({ found: Q.exists(ids.pipe(Q.where(Q.eq(items.id, id)), maybeLock)) }))
Pg.Executor.make().prepare(maybeLockedRead).execute({ id: 1 })
My.Executor.make().prepare(maybeLockedRead).execute({ id: 1 })
// @ts-expect-error preparation must retain a conditional lock inside a subquery
Sq.Executor.make().prepare(maybeLockedRead)
// @ts-expect-error compilation must reject the same statement
Sq.Compiler.compile(maybeLockedRead)
Sq.Executor.make().prepare(Statement.make({ id: items.id }, ({ id }) =>
  Q.select({ found: Q.exists(ids.pipe(Q.where(Q.eq(items.id, id)), Q.when(false, Q.lock("update")))) })))
const ordered = optional.pipe(Q.orderBy(items.note))
const stillNullable: Q.ResultRow<typeof ordered> = { note: null }

const flags = Q.values([{ flag: Q.exists(locked) }]).pipe(Q.as("flags"))
const viaValues = Q.select({ flag: flags.flag }).pipe(Q.from(flags))
const arrays = Q.unnest({ flag: [Q.exists(locked)] }, "arrays")
const viaUnnest = Q.select({ flag: arrays.flag }).pipe(Q.from(arrays))
type Values = Assert<Equal<Q.RequirementsOf<typeof viaValues>, "rowLocking">>
type Unnest = Assert<Equal<Q.RequirementsOf<typeof viaUnnest>, "rowLocking">>
const rawInsert = Q.insert(Table.make("checks", { flag: Column.boolean() }))
  .pipe(Q.from(Q.values([{ flag: Q.exists(locked) }])))
// @ts-expect-error Row locks inside VALUES are still unsupported
sqlite.render(rawInsert)
const action = Q.insert(items, plain).pipe(Pg.Query.onConflict("id", {
  update: { title: "updated" },
  where: Q.regexMatch(items.title, "a")
}))
type Conflict = Assert<Equal<Q.RequirementsOf<typeof action>, "insertConflict" | "conflictWhere" | "regex">>
// @ts-expect-error MySQL has no ON CONFLICT predicate
mysql.render(action)
const created = Q.createTable(items, { ifNotExists: true })
const dropped = Q.dropTable(items, { ifExists: true })
type Create = Assert<Equal<Q.RequirementsOf<typeof created>, "createTableIfNotExists">>
type Drop = Assert<Equal<Q.RequirementsOf<typeof dropped>, "dropTableIfExists">>

const orderBy = [{ value: Q.scalar(locked) }] as const
const windowed = Q.select({
  lag: Q.lag(items.id, { spec: { orderBy } }),
  first: Q.firstValue(items.id, { orderBy })
}).pipe(Q.from(items))
type WindowRequirements = Assert<Equal<Q.RequirementsOf<typeof windowed>, "rowLocking">>
// @ts-expect-error Window ordering cannot hide a nested lock
sqlite.render(windowed)
const numbered = Q.select({ row: Q.rowNumber({ orderBy }) }).pipe(Q.from(items))
type RowRequirements = Assert<Equal<Q.RequirementsOf<typeof numbered>, "rowLocking">>

const checked = items.pipe(Check.make("has_letters", (row) => Q.regexMatch(row.title, "[a-z]")))
const check = Q.createTable(checked)
type DdlCheck = Assert<Equal<Q.RequirementsOf<typeof check>, "regex">>
// @ts-expect-error a CHECK requiring regex must target a regex-capable engine
sqlite.render(check)
sqlite.render(Q.select({ id: checked.id }).pipe(Q.from(checked)))
const generated = Table.make("generated", {
  flag: Column.boolean().pipe(Column.default(Q.regexMatch("title", "[a-z]")))
})
const withDefault = Q.createTable(generated)
type Default = Assert<Equal<Q.RequirementsOf<typeof withDefault>, "regex">>
// @ts-expect-error the default expression requires regex support
sqlite.render(withDefault)

const reader = Pg.Executor.make().pipe(Pg.Executor.readOnly)
const custom = Q.select({ result: Pg.Function.call("custom", items.title) }).pipe(Q.from(items))
type Custom = Assert<Equal<Q.CapabilitiesOfPlan<typeof custom>, "read" | "opaque">>
Pg.Executor.make().stream(custom)
Pg.Executor.make().execute(custom)
// @ts-expect-error the server function has no read-only declaration
reader.execute(custom)
const routine = Pg.Function.define({ name: "name_from_id", parameters: [Type.int()], returns: Type.text() })
const trusted = Pg.Function.define({ name: "name_from_id", parameters: [Type.int()], returns: Type.text(), readOnly: true })
// @ts-expect-error user-defined functions default to opaque
reader.execute(Q.select({ value: routine(items.id) }).pipe(Q.from(items)))
reader.execute(Q.select({ value: trusted(items.id) }).pipe(Q.from(items)))

const docs = Table.make("docs", { data: Column.json(Schema.Struct({ key: Schema.Number })) })
const text = Q.select({ title: items.title }).pipe(Q.from(items), Q.lock("share"))
const predicate = Q.select({ value: Json.pathExists(docs.data, Q.scalar(text)) }).pipe(Q.from(docs))
const jsonSet = Q.select({ value: Json.set(docs.data, Json.key("key"), Q.scalar(locked)) }).pipe(Q.from(docs))
type Path = Assert<Equal<Q.RequirementsOf<typeof predicate>, "rowLocking">>
type Replacement = Assert<Equal<Q.RequirementsOf<typeof jsonSet>, "rowLocking">>
// @ts-expect-error a path expression can require a row lock
reader.execute(predicate)
// @ts-expect-error an update expression can require a row lock
reader.execute(jsonSet)
// @ts-expect-error JSON mutation operands still depend on their source
postgres.render(Q.select({ value: Json.set(docs.data, Json.key("key"), items.id) }).pipe(Q.from(docs)))
// @ts-expect-error a piped JSON operation must keep its replacement in scope
postgres.render(Q.select({ value: docs.data.key.pipe(Json.set(items.id)) }).pipe(Q.from(docs)))

const series = Pg.Query.generateSeries(1, 3)
const one = Q.select({ n: series.value }).pipe(Q.from(series), Q.limit(1))
const nestedSeries = Q.select({
  first: Q.scalar(one),
  exists: Q.exists(one),
  contains: Q.inSubquery(1, one),
  any: Q.compareAny(1, one, "lte"),
  all: Q.compareAll(1, one, "gte")
})
postgres.render(nestedSeries)
type NestedDialect = Assert<Equal<Q.DialectsOf<typeof nestedSeries>, "postgres">>
// @ts-expect-error the subquery still needs PostgreSQL even when the outer SELECT has no FROM
mysql.render(nestedSeries)
// @ts-expect-error quantified comparisons check compatible operand types like IN
Q.compareAny(items.title, ids, "eq")
// @ts-expect-error ALL needs a comparable scalar
Q.compareAll(items.title, ids, "gt")
// @ts-expect-error IN compares the left operand to the projected column
Q.inSubquery(items.title, ids)
