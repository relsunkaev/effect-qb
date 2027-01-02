import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import * as Context from "effect/Context"
import { Column, Executor, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import * as My from "effect-qb/mysql"

const users = Table.make("users", { id: Column.int(), name: Column.text() })
const read = Q.select({ id: users.id }).pipe(Q.from(users))
const postgres = Pg.Renderer.make()
const mysql = My.Renderer.make()
const sqlite = Sq.Renderer.make()

Executor.explainQuery(postgres.render(read), { format: "json", analyze: true })
Executor.explainQuery(mysql.render(read), { format: "text", analyze: true })
Executor.explainQuery(mysql.render(read), { format: "json" })
Executor.explainQuery(sqlite.render(read), { format: "text" })
// @ts-expect-error SQLite only supports EXPLAIN QUERY PLAN.
Executor.explainQuery(sqlite.render(read), { format: "json" })
// @ts-expect-error SQLite cannot execute EXPLAIN ANALYZE.
Executor.explainQuery(sqlite.render(read), { analyze: true })
// @ts-expect-error MySQL ANALYZE always returns TREE output.
Executor.explainQuery(mysql.render(read), { format: "json", analyze: true })
declare const maybe: boolean
// @ts-expect-error A union can only accept options legal for both dialects.
Executor.explainQuery(maybe ? sqlite.render(read) : postgres.render(read), { format: "json" })

const settings = { renderer: postgres, valueMappings: { text: { fromDriver: () => 123 } } }
// @ts-expect-error A supplied renderer owns its mappings.
Pg.Executor.make(settings)
// @ts-expect-error SQLite also rejects overrides ignored by a supplied renderer.
Sq.Executor.make({ ...settings, renderer: sqlite })
// @ts-expect-error MySQL also rejects overrides ignored by a supplied renderer.
My.Executor.make({ ...settings, renderer: mysql })
Pg.Executor.make({ renderer: Pg.Renderer.make({ valueMappings: settings.valueMappings }) })

const guarded = Pg.Executor.make().pipe(Executor.requireMutationFilter, Executor.withPolicy(() => true))
const write = Q.delete(users)
const approved = write.pipe(Q.allowAllRows)
const filtered = write.pipe(Q.where(Q.eq(users.id, 2)))
guarded.execute(approved)
guarded.execute(filtered)
guarded.prepare(filtered).execute
guarded.execute(write.pipe(Q.where(true), Q.where(Q.eq(users.id, 1))))
guarded.execute(write.pipe(Q.where(false)))
guarded.execute(Q.truncate(users).pipe(Q.allowAllRows))
// @ts-expect-error A missing WHERE must be intentional.
guarded.execute(write)
// @ts-expect-error UPDATE has the same requirement as DELETE.
guarded.executeResult(Q.update(users, { name: "new" }))
// @ts-expect-error Preparation preserves the policy.
guarded.prepare(write)
// @ts-expect-error WHERE true cannot satisfy a mutation filter.
guarded.execute(write.pipe(Q.where(true)))
// @ts-expect-error TRUNCATE needs explicit intent.
guarded.execute(Q.truncate(users))
// @ts-expect-error Optional intent cannot authorize all branches.
guarded.execute(maybe ? approved : write)
// @ts-expect-error A compiled delete cannot bypass the same check.
guarded.prepare(Pg.Compiler.compile(write))
// @ts-expect-error A bound delete cannot bypass the same check.
guarded.execute(Pg.Compiler.compile(write).bind())
const byId = Statement.make({ id: users.id }, ({ id }) => write.pipe(Q.where(Q.eq(users.id, id))))
guarded.prepare(byId).execute({ id: 1 })
const all = Statement.make({ name: users.name }, ({ name }) => Q.update(users, { name }))
// @ts-expect-error A parameter in SET is not a filter.
guarded.prepare(all)
// @ts-expect-error The resolved statement retains the mutation policy.
guarded.prepare(Pg.Compiler.compile(all))
// @ts-expect-error Binding does not erase the mutation policy.
guarded.execute(Pg.Compiler.compile(all).bind({ name: "new" }))
const gone = write.pipe(Q.returning({ id: users.id }), Q.with("gone"))
const nested = Q.select({ id: gone.id }).pipe(Q.from(gone))
// @ts-expect-error An outer SELECT cannot authorize a nested mutation.
guarded.execute(nested)
// @ts-expect-error Nor can an unrelated outer filter supply a nested WHERE.
guarded.execute(nested.pipe(Q.where(Q.eq(gone.id, 2))))
const explicit = approved.pipe(Q.returning({ id: users.id }), Q.with("explicit"))
guarded.execute(Q.select({ id: explicit.id }).pipe(Q.from(explicit)))

const customText = Pg.Executor.valueMappings({
  text: {
    fromDriver: input => String(input),
    toDriver: text => text.trim()
  },
  int4: { toDriver: n => n.toFixed(0), fromDriver: n => Number(n) },
  bool: { fromDriver: Boolean }
})
Pg.Executor.make({ valueMappings: customText })
Pg.Renderer.make({ valueMappings: customText })
// @ts-expect-error A checked decoder belongs to the dialect whose types were validated.
My.Executor.make({ valueMappings: customText })
// @ts-expect-error The numeric fallback also handles big integers and decimal strings.
Pg.Executor.valueMappings({ numeric: { fromDriver: () => 123 } })
// @ts-expect-error The stored text representation must be a string.
Pg.Executor.valueMappings({ text: { fromDriver: () => 123 } })
// @ts-expect-error The encoder receives a stored integer, not a string.
Pg.Executor.valueMappings({ int4: { toDriver: (v: string) => v } })
// @ts-expect-error Column decoders still perform application schema conversion.
Sq.Executor.valueMappings({ date: { fromDriver: () => new Date() } })
// @ts-expect-error SQLite has no PostgreSQL jsonb mapping key.
Sq.Executor.valueMappings({ jsonb: { fromDriver: () => ({}) } })
// @ts-expect-error Normalized drivers bypass result mappings.
My.Executor.valueMappings({ text: { fromDriver: String } }, "normalized")
// @ts-expect-error A type argument alone cannot switch transport mode at runtime.
My.Executor.valueMappings<"normalized">({ text: { toDriver: text => text.trim() } })
const normalized = My.Executor.valueMappings({ text: { toDriver: text => text.toLowerCase() } }, "normalized")
My.Executor.make({ valueMappings: normalized, driverMode: "normalized" })
// @ts-expect-error A checked raw decoder would be ignored by a normalized transport.
Pg.Executor.make({ driverMode: "normalized", valueMappings: customText })

const scoped = Sq.Executor.fromClient().execute(read)
const run = scoped.pipe(Effect.provide(Sq.Executor.clientLayer()))
declare const sqliteService: Effect.Services<typeof scoped>
const postgresScoped = Pg.Executor.fromClient().execute(read)
// @ts-expect-error Client requirements are dialect specific.
const invalidService: Effect.Services<typeof postgresScoped> = sqliteService
// @ts-expect-error The dialect layer is required even in a context with an ambient SQL client.
const invalidRun: typeof run = scoped
const knownBuffer: "buffered" = Sq.Executor.make().streaming
const incremental = <D extends { readonly streaming: "cursor" | "incremental" | "transaction-cursor" }>(executor: D) => executor
incremental(Pg.Executor.fromClient())
incremental(My.Executor.fromClient().pipe(Executor.readOnly))
// @ts-expect-error SQLite's default driver buffers reads.
incremental(Sq.Executor.fromClient())
// @ts-expect-error An arbitrary ambient SqlClient may buffer rows.
incremental(Pg.Executor.make())
const buffered = Pg.Executor.make({ driver: Pg.Executor.driver(() => Effect.succeed([])) })
const customBuffer: "buffered" = buffered.streaming
// @ts-expect-error An execute-only driver buffers reads.
incremental(buffered)
const create = Q.insert(users, { id: 1, name: "Ada" })
const lite = Sq.Executor.make().executeResult(create)
const pg = Pg.Executor.make().executeResult(create)
const my = My.Executor.make().prepare(create).executeResult
const query = My.Executor.make().executeResult(read)
const ddl = Pg.Executor.make().executeResult(Q.createTable(users))
const returning = Pg.Executor.make().executeResult(create.pipe(Q.returning({ id: users.id })))
declare const liteValue: Effect.Success<typeof lite>
declare const pgValue: Effect.Success<typeof pg>
declare const myValue: Effect.Success<typeof my>
declare const readValue: Effect.Success<typeof query>
declare const ddlValue: Effect.Success<typeof ddl>
declare const returned: Effect.Success<typeof returning>
const noRows: readonly [] = pgValue.rows
const pgCount: number | undefined = pgValue.affectedRows
// @ts-expect-error Acknowledgement does not guarantee an affected-row count.
const mustHaveCount: number = pgValue.affectedRows
// @ts-expect-error SQLite's default adapter supplies no mutation count.
liteValue.affectedRows
// @ts-expect-error PostgreSQL has no generated id header.
pgValue.insertId
const myId: string | number | undefined = myValue.insertId
// @ts-expect-error The default SELECT path has no mutation metadata.
readValue.affectedRows
// @ts-expect-error DDL has no mutation contract.
ddlValue.affectedRows
const returnedId: number | undefined = returned.rows[0]?.id

const precise = Pg.Executor.make().pipe(Pg.Executor.preciseErrors, Executor.withPolicy(() => true))
const byName = Statement.make({ name: users.name }, ({ name }) =>
  Q.select({ person: { id: users.id }, name: users.name }).pipe(Q.from(users), Q.where(Q.eq(users.name, name))))
const actual = precise.prepare(byName).execute({ name: "Ada" })
const compiled = Pg.Compiler.compile(byName).bindEffect({ name: "Ada" })
const preciseWrite = precise.execute(create)
declare const failure: Effect.Error<typeof actual>
declare const binding: Effect.Error<typeof compiled>
if (failure._tag === "ParameterEncodingError" && failure.reason === "missing") {
  const key: "name" = failure.parameter
}
if (binding.reason === "missing") {
  const key: "name" = binding.parameter
}
if (failure._tag === "RowDecodeError") {
  const path: readonly ["person", "id"] | readonly ["name"] = failure.projection.path
}
type WriteError = Effect.Error<typeof preciseWrite>
declare const writeError: WriteError
// @ts-expect-error Unparameterized insert returning no rows cannot fail during projection decoding.
if (writeError._tag === "RowDecodeError") throw writeError
// @ts-expect-error Ordinary plans have no named statement slots.
if (writeError._tag === "ParameterEncodingError") throw writeError
const policy: Extract<WriteError, { _tag: "QueryPolicyError" }> =
  { _tag: "QueryPolicyError", statement: "insert", policy: "custom" }

// Only a mandatory result hook can guarantee metadata, even on custom drivers.
class Connection extends Context.Service<Connection, { readonly id: bigint }>()("Connection") {}
const cursor = Sq.Executor.driver({
  streaming: "cursor",
  execute: () => Effect.succeed([]),
  stream: () => Stream.empty,
  executeResult: () => Effect.map(Connection, c => ({ rows: [], affectedRows: 1, insertId: c.id }))
})
const withMetadata = Sq.Executor.make({ driver: cursor })
incremental(withMetadata)
const custom = withMetadata.executeResult(create)
declare const customValue: Effect.Success<typeof custom>
const customCount: number = customValue.affectedRows
const customId: bigint = customValue.insertId
declare const customEnvironment: Effect.Services<typeof custom>
const connection: Connection = customEnvironment
// @ts-expect-error An execution hook's service cannot disappear.
const missing: never = customEnvironment
const noHook = buffered.executeResult(create)
declare const plainValue: Effect.Success<typeof noHook>
// @ts-expect-error An execute-only callback cannot return mutation metadata.
plainValue.affectedRows
declare const maybeHook: Pg.Executor.Driver
const dynamic = Pg.Executor.make({ driver: maybeHook }).executeResult(create)
declare const dynamicValue: Effect.Success<typeof dynamic>
const unknownCount: number | undefined = dynamicValue.affectedRows
// @ts-expect-error An optional custom driver hook may omit the count.
const definiteCount: number = dynamicValue.affectedRows
Sq.Transaction.run(tx => {
  const buffered: "buffered" = tx.streaming
  return tx.execute(read)
})
Pg.Transaction.run(tx => {
  const scoped: "transaction-cursor" | "driver" = tx.streaming
  return tx.execute(read)
})

const genericDriver = Executor.driver("sqlite", {
  streaming: "cursor",
  execute: () => Effect.succeed([]),
  stream: () => Stream.empty,
  executeResult: () => Effect.succeed({ rows: [], affectedRows: 2 })
})
// @ts-expect-error A direct driver must use a recognized stream mode.
Executor.fromDriver(sqlite, { ...genericDriver, streaming: "custom" })
const generic = Executor.fromDriver(sqlite, genericDriver)
const genericResult = generic.executeResult(create)
declare const genericValue: Effect.Success<typeof genericResult>
const genericCount: number = genericValue.affectedRows
const genericCursor: "cursor" = generic.streaming
const genericBuffer: "buffered" = Executor.fromSqlClient(sqlite).streaming
const customFailure = new Executor.ParameterEncodingError("driver", "invalid")
const driverError = Executor.fromDriver(sqlite, Executor.driver("sqlite", () => Effect.fail(customFailure)))
  .pipe(Executor.preciseErrors).execute(create)
const externalError: Effect.Error<typeof driverError> = customFailure
const simple = Executor.make("sqlite", () => Effect.fail(customFailure)).pipe(Executor.preciseErrors)
const fallbackBuffer: "buffered" = simple.streaming
const simpleResult = simple.executeResult(create)
const customError: Effect.Error<typeof simpleResult> = customFailure
declare const simpleValue: Effect.Success<typeof simpleResult>
// @ts-expect-error A plan callback does not have a result hook.
simpleValue.affectedRows

const dialectSimple = Pg.Executor.custom(() => Effect.fail(customFailure)).pipe(Executor.preciseErrors)
const dialectBuffer: "buffered" = dialectSimple.streaming
const dialectResult = dialectSimple.executeResult(create)
const callbackFailure: Effect.Error<typeof dialectResult> = customFailure
declare const dialectValue: Effect.Success<typeof dialectResult>
// @ts-expect-error No metadata is returned by a plan callback.
dialectValue.affectedRows
