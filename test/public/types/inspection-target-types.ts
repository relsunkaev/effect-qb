import * as Schema from "effect/Schema"
import { Analysis, Column, Query as Q, Table, type Plan } from "effect-qb"
import * as Inspection from "effect-qb/inspection"
import * as Pg from "effect-qb/postgres"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Vector from "effect-qb/postgres/vector"
import * as Sq from "effect-qb/sqlite"

type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T

const items = Table.make("items", { id: Column.int(), note: Column.text() })
const audit = Pg.Schema.make("audit").table("events", { id: Column.int() })
const archived = Table.alias(audit, "old")
const read = Q.select({ id: items.id }).pipe(Q.from(items))
const select = read.pipe(Q.leftJoin(archived, Q.eq(items.id, archived.id)))
export const report = Q.analyze(select)
type Sources = Assert<Equal<typeof report.reads[number], "items" | "audit.events">>
type PureRead = Assert<Equal<typeof report.writes[number], never>>
type Kind = Assert<Equal<typeof report.statement, "select">>
type Reads = Assert<Equal<typeof report.capabilities[number], "read">>
const reusable: Q.QueryAnalysis = report
const generic: Q.QueryAnalysis<typeof select> = report
report.reads.includes("something-else")
report.requirements.includes("returning")

const insert = Q.insert(items, { id: 1, note: "new" }).pipe(Q.returning({ id: items.id }))
const result = Inspection.analyze(insert)
type Write = Assert<Equal<typeof result.writes[number], "items">>
type Mutation = Assert<Equal<typeof result.capabilities[number], "write">>
type Features = Assert<Equal<typeof result.requirements[number], "returning">>
type Engines = Assert<Equal<typeof result.dialects[number], "sqlite" | "postgres">>
export const flavors = Analysis.dialects(insert)
type Same = Assert<Equal<typeof flavors[number], typeof result.dialects[number]>>
const both = Q.analyze(Q.update(items, { note: "changed" }).pipe(Q.from(archived)))
type Source = Assert<Equal<typeof both.reads[number], "audit.events">>
type Destination = Assert<Equal<typeof both.writes[number], "items">>
const created = Q.analyze(Q.createTable(items))
type Ddl = Assert<Equal<typeof created.writes[number], "items">>
const removed = Q.analyze(Q.delete(archived))
type Delete = Assert<Equal<typeof removed.writes[number], "audit.events">>
const cte = select.pipe(Q.with("history"))
const nested = Q.analyze(Q.select({ id: cte.id }).pipe(Q.from(cte)))
type Nested = Assert<Equal<typeof nested.reads[number], "items" | "audit.events">>
const subquery = Q.analyze(Q.select({ exists: Q.exists(read) }))
type Subquery = Assert<Equal<typeof subquery.reads[number], "items">>
const union = Q.analyze(Q.union(read, select))
type SetReads = Assert<Equal<typeof union.reads[number], "items" | "audit.events">>

declare const broad: Plan.Any
const dynamic = Q.analyze(broad)
type DynamicNames = Assert<Equal<typeof dynamic.reads[number], string>>
type DynamicFeatures = Assert<Equal<typeof dynamic.requirements[number], Q.SqlFeature>>
type DynamicCapabilities = Assert<Equal<typeof dynamic.capabilities[number], Q.QueryCapability>>
const unknownTarget: Inspection.Target = { dialect: "sqlite" }
declare const installed: readonly string[]
declare const disabled: readonly Q.SqlFeature[]
declare const minor: number

export const sql = Inspection.forTarget({ dialect: "sqlite", serverVersion: [3, 35] })
const valid: typeof insert = insert.pipe(sql)
Sq.Renderer.make().render(valid)
// @ts-expect-error RETURNING was added in 3.35
insert.pipe(Inspection.forTarget({ dialect: "sqlite", serverVersion: [3, 34, 99] }))
// @ts-expect-error omitted minor and patch are zero for a known version
Inspection.forTarget({ dialect: "sqlite", serverVersion: [3] })(insert)
// @ts-expect-error PostgreSQL supports RETURNING but the deployment has disabled it
insert.pipe(Inspection.forTarget({ dialect: "postgres", disabledFeatures: ["returning"] }))
// @ts-expect-error MySQL cannot return these rows
Inspection.forTarget({ dialect: "mysql" })(insert)
const except = Q.except(read, read)
except.pipe(Inspection.forTarget({ dialect: "mysql", serverVersion: [8, 0, 31] }))
// @ts-expect-error MySQL EXCEPT needs 8.0.31, test the third component
except.pipe(Inspection.forTarget({ dialect: "mysql", serverVersion: [8, 0, 30] }))
const merged = Q.merge(items, audit, Q.eq(items.id, audit.id), { whenMatched: { delete: true } })
merged.pipe(Inspection.forTarget({ dialect: "postgres", serverVersion: [15] }))
// @ts-expect-error PostgreSQL MERGE needs 15
merged.pipe(Inspection.forTarget({ dialect: "postgres", serverVersion: [14, 9] }))
// @ts-expect-error version components must be nonnegative integers
Inspection.forTarget({ dialect: "postgres", serverVersion: [-1] })
// @ts-expect-error fractions are not version components
Inspection.forTarget({ dialect: "mysql", serverVersion: [8, 1.5] })

const uuid = Q.select({ id: Pg.Function.uuidGenerateV4() })
const ext = Inspection.analyze(uuid)
type Extension = Assert<Equal<typeof ext.extensions[number], "uuid-ossp">>
uuid.pipe(Inspection.forTarget({ dialect: "postgres", extensions: ["uuid-ossp"] }))
// @ts-expect-error an empty installation explicitly excludes uuid-ossp
uuid.pipe(Inspection.forTarget({ dialect: "postgres", extensions: [] }))
// @ts-expect-error the deployment is the wrong engine
uuid.pipe(Inspection.forTarget({ dialect: "mysql" }))
uuid.pipe(Inspection.forTarget({ dialect: "postgres" }))
uuid.pipe(Inspection.forTarget({ dialect: "postgres", extensions: installed }))
insert.pipe(Inspection.forTarget({ dialect: "sqlite", serverVersion: [3, minor], disabledFeatures: disabled }))
Inspection.forTarget(unknownTarget)(insert)
Inspection.forTarget({ dialect: "sqlite", serverVersion: [3, 34] })(broad)

const docs = Table.make("docs", {
  title: Column.text(), embedding: Vector.column(3), history: Vector.column(3).pipe(Pg.Column.array())
})
const vector = Q.select({ embedding: docs.embedding, score: Trigram.similarity(docs.title, "a") }).pipe(Q.from(docs))
const vectorReport = Q.analyze(vector)
type Extensions = Assert<Equal<typeof vectorReport.extensions[number], "vector" | "pg_trgm">>
vector.pipe(Inspection.forTarget({ dialect: "postgres", extensions: ["pg_trgm", "vector"] }))
// @ts-expect-error the expression extension is installed, but the column needs vector
vector.pipe(Inspection.forTarget({ dialect: "postgres", extensions: ["pg_trgm"] }))
const vectorArray = Q.analyze(Q.select({ history: docs.history }).pipe(Q.from(docs)))
type ArrayExtension = Assert<Equal<typeof vectorArray.extensions[number], "vector">>
const ddl = Q.analyze(Q.createTable(docs))
type DdlExtension = Assert<Equal<typeof ddl.extensions[number], "vector">>

const generated = Table.make("generated", {
  id: Column.uuid().pipe(Column.default(Pg.Function.uuidGenerateV4()))
})
const creation = Q.analyze(Q.createTable(generated))
type DefaultExtension = Assert<Equal<typeof creation.extensions[number], "uuid-ossp">>
const ci = Pg.Type.define({ name: "citext", extension: "citext", schema: Schema.String })
const titles = Table.make("titles", { title: ci.column() })
const copy = Q.insert(titles).pipe(Q.from(Q.unnest({ title: ["a", "b"] }, "entries")))
const bulk = Q.analyze(copy)
type UnnestExtension = Assert<Equal<typeof bulk.extensions[number], "citext">>

const comparison = Q.select({ ok: Q.isNotNull(titles.title) }).pipe(Q.from(titles))
const predicate = Q.analyze(comparison)
type PredicateExtension = Assert<Equal<typeof predicate.extensions[number], "citext">>
const truncate = Q.analyze(Q.truncate(items))
type TruncateWrite = Assert<Equal<typeof truncate.writes[number], "items">>
const mergedReport = Q.analyze(merged)
type MergeRead = Assert<Equal<typeof mergedReport.reads[number], "audit.events">>
type MergeWrite = Assert<Equal<typeof mergedReport.writes[number], "items">>
const writable = insert.pipe(Q.with("created"))
const changed = Q.analyze(Q.select({ id: writable.id }).pipe(Q.from(writable)))
type NestedWrite = Assert<Equal<typeof changed.writes[number], "items">>
type NestedCapabilities = Assert<Equal<typeof changed.capabilities[number], "read" | "write">>
type NestedDialect = Assert<Equal<typeof changed.dialects[number], "postgres">>
declare const enabled: boolean
const conditional = Q.analyze(read.pipe(Q.when(enabled, Q.leftJoin(archived, Q.eq(items.id, archived.id)))))
type OptionalReads = Assert<Equal<typeof conditional.reads[number], "items" | "audit.events">>
// @ts-expect-error aliases aren't base table names
const aliasIsNotRead: typeof conditional.reads[number] = "old"
// @ts-expect-error the analysis does not make a read-only SELECT writable
const noWrite: typeof report.capabilities[number] = "write"
// @ts-expect-error runtime order and occurrence counts are not promised
const exactOrder: readonly ["items", "audit.events"] = report.reads

// @ts-expect-error an unknown major version does not hide an invalid minor
Inspection.forTarget({ dialect: "sqlite", serverVersion: [minor, -1] })
// @ts-expect-error unknown facts can be omitted, but undefined is not a valid component
Inspection.forTarget({ dialect: "sqlite", serverVersion: [3, undefined] })
declare const sometimesDisabled: readonly ["returning"] | readonly []
insert.pipe(Inspection.forTarget({ dialect: "sqlite", disabledFeatures: sometimesDisabled }))

const checkedTable = Table.make("checked", {
  id: Column.uuid().pipe(Column.default(Pg.Function.uuidGenerateV4())),
  data: Pg.Column.jsonb(Schema.Struct({ quantity: Schema.NumberFromString })).pipe(Pg.Column.checkJsonSchema())
})
const create = Q.createTable(checkedTable)
const checks = Q.analyze(create)
type DdlChecks = Assert<Equal<typeof checks.extensions[number], "uuid-ossp" | "pg_jsonschema">>
const drop = Q.analyze(Q.dropTable(checkedTable))
type DropRequirements = Assert<Equal<typeof drop.extensions[number], never>>
// @ts-expect-error the resolved JSON Schema check also needs the extension
create.pipe(Inspection.forTarget({ dialect: "postgres", extensions: ["uuid-ossp"] }))

declare const extensionName: string
const custom = Pg.Type.define({ name: "metadata", extension: extensionName, schema: Schema.String })
const records = Table.make("records", { value: custom.column() })
const unknown = Q.select({ value: records.value }).pipe(Q.from(records))
const unknownReport = Q.analyze(unknown)
type UnknownExtension = Assert<Equal<typeof unknownReport.extensions[number], string>>
unknown.pipe(Inspection.forTarget({ dialect: "postgres", extensions: [] }))
const mixed = Q.select({ value: records.value, id: Pg.Function.uuidGenerateV4() }).pipe(Q.from(records))
// @ts-expect-error a dynamic descriptor cannot erase a known expression requirement
mixed.pipe(Inspection.forTarget({ dialect: "postgres", extensions: [] }))
