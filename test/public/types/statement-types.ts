import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Json, Projection, Query, Statement, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const events = Table.make("events", {
  id: Column.int().pipe(Column.brand, Column.primaryKey),
  payload: Column.json(Schema.Struct({ count: Schema.NumberFromString })),
  note: Column.text().pipe(Column.nullable)
})

const find = Statement.make({ id: events.id }, ({ id }) =>
  Query.select({ payload: events.payload, id: events.id }).pipe(
    Query.from(events),
    Query.where(Query.eq(events.id, id))
  ))
declare const key: Table.SelectOf<typeof events>["id"]
const input: Statement.InputOf<typeof find> = { id: key }
const compiled = Pg.Compiler.compile(find)
const bound = compiled.bind(input)
const row: Query.ResultRow<typeof bound.plan> = { payload: { count: 4 }, id: key }
void row
Query.analyze(find.plan)
const schema = Projection.compile(find.plan).schema
const schemaRow: Schema.Schema.Type<typeof schema> = row
void schemaRow
// @ts-expect-error inspect the plan but compile its owning statement
Pg.Compiler.compile(find.plan)
const inspected: Statement.PlanOf<typeof find> = find.plan
// @ts-expect-error annotating a plan cannot erase the binding requirement
Pg.Compiler.compile(inspected)
// @ts-expect-error the plan still contains unbound parameters
Pg.Renderer.make().render(find.plan)
// @ts-expect-error raw execution cannot bypass statement binding
Pg.Executor.make().execute(compiled.plan)
// @ts-expect-error bindings live on the artifact, not on the logical plan
Pg.Executor.make().prepare(bound.plan)
// @ts-expect-error piping another clause cannot erase unbound parameters
Pg.Executor.make().execute(find.plan.pipe(Query.limit(1)))
// @ts-expect-error foreign unbound plans are rejected at statement construction
const foreign = Statement.make({ id: events.id }, () => find.plan)
// @ts-expect-error a new statement cannot claim the inputs of an existing plan
Pg.Compiler.compile(foreign)
// @ts-expect-error named input required
compiled.bind()
// @ts-expect-error a raw number cannot stand in for a branded id
compiled.bind({ id: 1 })
// @ts-expect-error unexpected input name
compiled.bind({ id: key, foo: key })
const extra = { id: key, other: key }
declare const maybeExtra: typeof input | typeof extra
// @ts-expect-error every possible input must declare only known names
compiled.bind(maybeExtra)
// @ts-expect-error validate the names of variables as well as object literals
compiled.bind(extra)
// @ts-expect-error effectful binding checks names as well
compiled.bindEffect(extra)
const prepared = Pg.Executor.make().prepare(find)
// @ts-expect-error a union cannot hide an undeclared parameter from the executor
prepared.execute(maybeExtra)
const result = prepared.execute(input)
const rows: Effect.Success<typeof result> = [row]
void rows
// @ts-expect-error prepared statements enforce the declared parameter name
prepared.execute({ other: key })
// @ts-expect-error prepared statements reject variables with extra parameters
prepared.execute(extra)
// @ts-expect-error prepared statements require the branded type
prepared.stream({ id: 1 })
// @ts-expect-error input remains an object even with one parameter
compiled.bind(key)
// @ts-expect-error no implicit conversion of the selected payload
const wrongRow: Query.ResultRow<typeof bound.plan> = { payload: { count: "4" }, id: key }

const insert = Statement.make({ id: events.id, payload: events.payload, note: events.note }, (args) =>
  Query.insert(events, args))
const insertRow = { id: key, payload: { count: 7 }, note: null }
Pg.Compiler.compile(insert).bind(insertRow)
My.Compiler.compile(insert).bind(insertRow)
Sq.Compiler.compile(insert).bind(insertRow)
// @ts-expect-error column types are application values
Pg.Compiler.compile(insert).bind({ id: key, payload: { count: "7" }, note: null })
// @ts-expect-error nullability does not make a parameter optional
Sq.Compiler.compile(insert).bind({ id: key, payload: { count: 7 } })

const plain = Pg.Compiler.compile(Query.select({ number: Query.literal(1) }))
plain.bind()
Pg.Renderer.make().render(plain.plan)
Pg.Executor.make().execute(plain.bind().plan)
// @ts-expect-error a static plan has no arguments
plain.bind({ number: 2 })
// @ts-expect-error incomplete plans are rejected
Pg.Compiler.compile(Query.select({ id: events.id }))
// @ts-expect-error a statement cannot hide an absent source
Statement.make({ id: events.id }, ({ id }) => Query.select({ key: id, id: events.id }))
const pgOnly = Statement.make({ data: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString })) },
  ({ data }) => Query.select({ data, count: data.count }))
const projection: Query.ResultRow<Statement.PlanOf<typeof pgOnly>> = { data: { count: 42 }, count: "42" }
void projection
Pg.Compiler.compileEffect(pgOnly).pipe(
  Effect.flatMap((statement) => statement.bindEffect({ data: { count: 1 } }))
)
// @ts-expect-error a PostgreSQL parameter expression carries the dialect of its witness
My.Compiler.compile(pgOnly)
// @ts-expect-error the effect compiler enforces the same dialect boundary
Sq.Compiler.compileEffect(pgOnly)

const returning = Statement.make({ id: events.id, payload: events.payload, note: events.note }, (fields) =>
  Query.insert(events, fields).pipe(Query.returning({ payload: events.payload, note: events.note })))
const saved = Sq.Executor.make().prepare(returning).execute(insertRow)
const optional: Effect.Success<typeof saved> = [{ payload: { count: 2 }, note: null }]
void optional
// @ts-expect-error statement compilation must retain RETURNING's dialect restrictions
My.Compiler.compile(returning)
// @ts-expect-error a read-only executor cannot prepare a mutation
Pg.Executor.make().pipe(Pg.Executor.readOnly).prepare(returning)
// @ts-expect-error a returning mutation cannot be streamed
Pg.Executor.make().prepare(returning).stream(insertRow)

const filtered = Statement.make({ max: Column.int() }, ({ max }) =>
  Query.select({ nested: { note: events.note, count: events.payload.count } }).pipe(
    Query.from(events), Query.where(Query.isNotNull(events.note)), Query.limit(max)
  ))
const filteredRows = Sq.Executor.make().prepare(Sq.Compiler.compile(filtered)).execute({ max: 1 })
const narrowed: Effect.Success<typeof filteredRows> = [{ nested: { note: "read", count: "4" } }]
void narrowed
// @ts-expect-error predicate narrowing survives compilation and preparation
const invalidNote: Effect.Success<typeof filteredRows> = [{ nested: { note: null, count: "4" } }]
// @ts-expect-error a nested JSON path retains its stored representation
const invalidCount: Effect.Success<typeof filteredRows> = [{ nested: { note: "read", count: 4 } }]

const numericText = Column.text().pipe(Column.schema(Schema.NumberFromString))
const counters = Table.make("counters", { count: numericText.pipe(Column.primaryKey) })
Column.text().pipe(Column.references(() => counters.count))
const json = Statement.make({ count: counters.count, custom: Column.custom(Schema.NumberFromString, Type.text()) },
  ({ count, custom }) => Query.select({
    count, wrapped: Json.toJson(count), object: Json.buildObject({ count, column: counters.count }),
    list: Json.buildArray(count, custom)
  }).pipe(Query.from(counters)))
const asJson = Sq.Executor.make().prepare(json).execute({ count: 7, custom: 9 })
const encoded: Effect.Success<typeof asJson> = [
  { count: 7, wrapped: "7", object: { count: "7", column: "8" }, list: ["7", "9"] }
]
declare const jsonRow: Effect.Success<typeof asJson>[number]
const count: number = jsonRow.count
const wrapped: string = jsonRow.wrapped
const stored: string = jsonRow.object.count
const column: string = jsonRow.object.column
const item: string = jsonRow.list[1]
// @ts-expect-error whole scalar columns decode before reaching callers
const encodedCount: string = jsonRow.count
// @ts-expect-error JSON constructors expose the encoded value
const decodedCount: number = jsonRow.list[0]
