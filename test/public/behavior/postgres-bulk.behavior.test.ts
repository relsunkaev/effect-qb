import { expect, test } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import { Column, Query, Table } from "effect-qb"
import * as Bulk from "effect-qb/postgres/bulk"
import * as Pg from "effect-qb/postgres"
import { unsafeAny, unsafeNever } from "../../helpers/unsafe.ts"

const entries = Table.make("bulk_entries", {
  id: Column.int().pipe(Column.primaryKey),
  label: Column.text().pipe(Column.nullable),
  data: Pg.Column.jsonb(Schema.Struct({ n: Schema.NumberFromString }))
})
const item = (id: number) => ({ id, data: { n: id } })

// Control the wire while exercising the same transaction and projection logic.
const client = (log: string[], query: (
  sql: string, params: readonly unknown[]
) => Effect.Effect<readonly Record<string, unknown>[]> = () => Effect.succeed([])) => {
  const step = (name: string) => () => Effect.sync(() => { log.push(name) })
  const transactionService = SqlClient.TransactionConnection(0)
  const withTransaction = SqlClient.makeWithTransaction({
    transactionService, spanAttributes: [],
    acquireConnection: () => Effect.succeed(unsafeAny({})),
    begin: step("begin"), commit: step("commit"), rollback: step("rollback"),
    savepoint: step("savepoint"), rollbackSavepoint: step("abort"), releaseSavepoint: step("release")
  })
  return Effect.provideService(SqlClient.SqlClient, unsafeAny({
    transactionService, withTransaction,
    unsafe: (sql: string, params: readonly unknown[]) => {
      log.push("write")
      return query(sql, params)
    }
  }))
}

test("bulk upsert budgets conflict and returning parameters, aligns keys, and decodes rows", async () => {
  const log: string[] = []
  const seen: unknown[] = []
  const sync = Bulk.upsert(entries, [item(1), { data: { n: 2 }, id: 2 }], {
    target: ["id"], update: { label: "new", data: Query.excluded(entries.data) },
    returning: { data: entries.data, note: Query.literal("ok") }, maxParameters: 4
  })
  const result = await Effect.runPromise(sync.pipe(client(log, (sql, params) => {
    expect(sql).toContain('on conflict ("id") do update set "label" = $3, "data" = excluded."data"')
    expect(sql).toContain('returning "bulk_entries"."data" as "data", $4 as "note"')
    seen.push(params)
    return Effect.succeed([{ data: { n: String(seen.length) }, note: "ok" }])
  })))
  expect(seen).toEqual([[1, JSON.stringify({ n: "1" }), "new", "ok"], [JSON.stringify({ n: "2" }), 2, "new", "ok"]])
  expect(result).toEqual([{ data: { n: 1 }, note: "ok" }, { data: { n: 2 }, note: "ok" }])
  expect(log).toEqual(["begin", "write", "write", "commit"])
})

test("returning decode failures report the output offset and abort all chunks", async () => {
  const log: string[] = []
  let count = 0
  const failure = await Effect.runPromise(Bulk.insert(entries, [item(1), item(2)], {
    returning: { data: entries.data }, maxParameters: 2
  }).pipe(client(log, () => Effect.succeed([{ data: { n: count++ ? false : "1" } }])), Effect.flip))
  expect(failure).toMatchObject({ _tag: "RowDecodeError", rowIndex: 1 })
  expect(log).toEqual(["begin", "write", "write", "rollback"])
})

test("empty arrays skip execution and a single oversized conflict statement never reaches the wire", async () => {
  const log: string[] = []
  await Effect.runPromise(Effect.gen(function*() {
    expect(yield* Bulk.upsert(entries, [], { target: "id" })).toBeUndefined()
    expect(yield* Bulk.insert(entries, [], { returning: { id: entries.id } })).toEqual([])
    expect(log).toEqual([])
    const failure = yield* Effect.flip(Bulk.upsert(entries, [item(1)], {
      target: "id", update: { label: "parameter" }, maxParameters: 2
    }))
    expect(failure).toMatchObject({ reason: "parameter-limit-exceeded", maxParameters: 2, rowIndex: 0 })
  }).pipe(client(log)))
  expect(log).toEqual(["begin", "rollback"])
})

test("the sink waits for each write, flushes the tail and reuses no state across runs", async () => {
  const log: string[] = []
  const program = Stream.make(item(1), item(2), item(3)).pipe(
    Stream.rechunk(1),
    Stream.tap(row => Effect.sync(() => { log.push(String(row.id)) })),
    Stream.run(Bulk.insertSink(entries, { batchSize: 2, transaction: "batch" })),
    client(log)
  )
  await Effect.runPromise(program)
  await Effect.runPromise(program)
  const run = ["1", "2", "begin", "write", "commit", "3", "begin", "write", "commit"]
  expect(log).toEqual([...run, ...run])
})

test("interrupting a blocked write rolls back and stops pulling", async () => {
  const log: string[] = []
  await Effect.runPromise(Effect.gen(function*() {
    const writing = yield* Deferred.make<void>()
    const fiber = yield* Stream.make(item(1), item(2)).pipe(
      Stream.rechunk(1),
      Stream.tap(row => Effect.sync(() => { log.push(String(row.id)) })),
      Stream.run(Bulk.insertSink(entries, { batchSize: 1 })),
      client(log, () => Effect.gen(function*() {
        yield* Deferred.succeed(writing, undefined)
        return yield* Effect.never
      })),
      Effect.forkChild
    )
    yield* Deferred.await(writing)
    yield* Fiber.interrupt(fiber)
  }))
  expect(log).toEqual(["begin", "1", "write", "rollback"])
})

test("invalid configuration fails before pulling and invalid rows keep absolute input indices", async () => {
  const log: string[] = []
  await Effect.runPromise(Effect.gen(function*() {
    for (const options of [{ batchSize: 0 }, { batchSize: 0.5 }, { maxParameters: 65_536 }, { transaction: unsafeAny("maybe") }]) {
      const result = yield* Stream.make(item(1)).pipe(
        Stream.tap(() => Effect.sync(() => { log.push("pull") })),
        Stream.run(Bulk.insertSink(entries, options)), Effect.flip
      )
      expect(["BulkConfigurationError", "BulkInsertError"]).toContain(result._tag)
    }
    expect(log).toEqual([])
    const failure = yield* Stream.make(item(1), item(2), item(3), item(4.5)).pipe(
      Stream.run(Bulk.insertSink(entries, { batchSize: 2 })), Effect.flip
    )
    expect(failure).toMatchObject({
      _tag: "BulkBatchError", batchIndex: 1, rowIndex: 2, rowCount: 2,
      cause: { _tag: "BulkInsertError", reason: "invalid-row", rowIndex: 3 }
    })
  }).pipe(client(log)))
  expect(log).toEqual(["begin", "write", "rollback"])
})

test("insertStream rejects unknown columns at runtime when the source type has erased them", async () => {
  const log: string[] = []
  const row = { ...item(2), typo: "not a column" }
  const source: Stream.Stream<Table.InsertOf<typeof entries>> = Stream.make(item(1), row)
  const error = await Effect.runPromise(source.pipe(
    Bulk.insertStream(entries, { batchSize: 1 }), client(log), Effect.flip
  ))
  expect(error).toMatchObject({
    _tag: "BulkBatchError", batchIndex: 1, rowIndex: 1,
    cause: { _tag: "BulkInsertError", reason: "invalid-row", rowIndex: 1 }
  })
  expect(log).toEqual(["begin", "write", "rollback"])
})

test("validated producers snapshot getters and reject hidden unknown, generated and missing fields", async () => {
  const log: string[] = []
  const validate = Bulk.validateRows(entries)
  const write = Bulk.insertSink(entries, { validated: true, batchSize: 1 })
  const row = item(1)
  let reads = 0
  const source = Stream.make({ ...row, get id() { reads++; return row.id } })
  const seen: unknown[] = []
  await Effect.runPromise(source.pipe(
    validate,
    Stream.tap(value => Effect.sync(() => {
      expect(Object.isFrozen(value)).toBe(true)
      row.id = 2
    })),
    Stream.run(write),
    client(log, (_, params) => {
      seen.push(params)
      return Effect.succeed([])
    })
  ))
  expect(reads).toBe(1)
  expect(seen).toEqual([[1, JSON.stringify({ n: "1" })]])
  const generated = Table.make("generated", {
    id: Column.int(), auto: Column.int().pipe(Pg.Column.identityAlways)
  })
  for (const value of [{ id: 1, typo: true }, { id: 2, auto: 9 }, {}]) {
    const failed = await Effect.runPromise(Stream.make({ id: 0 }, unsafeNever(value)).pipe(
      Stream.rechunk(1), Bulk.validateRows(generated), Stream.runDrain, Effect.flip
    ))
    expect(failed).toMatchObject({ _tag: "BulkRowError", rowIndex: 1 })
  }
  const unchecked = await Effect.runPromise(Stream.make(unsafeNever(item(1))).pipe(
    Stream.run(write), client(log), Effect.flip
  ))
  expect(unchecked).toMatchObject({ _tag: "BulkBatchError", cause: { reason: "invalid-row" } })
  expect(log).toEqual(["begin", "write", "commit", "begin", "rollback"])
})

test("a failed batch reports only earlier, independently committed batches", async () => {
  const rows = Stream.make(item(1), item(2.5))
  for (const transaction of ["all", "batch"] as const) {
    const write = rows.pipe(Bulk.insertStream(entries, { transaction, batchSize: 1 }))
    const log: string[] = []
    const error = await Effect.runPromise(write.pipe(client(log), Effect.flip))
    expect(error).toMatchObject({
      _tag: "BulkBatchError", batchIndex: 1, transaction, previouslyCommittedBatches: transaction === "batch" ? 1 : 0
    })
    expect(log.filter(step => step === "commit")).toHaveLength(transaction === "batch" ? 1 : 0)
    const tx: string[] = []
    const nested = await Effect.runPromise(write.pipe(Pg.Executor.withNormalizedTransaction, client(tx), Effect.flip))
    expect(nested).toMatchObject({ _tag: "BulkBatchError", batchIndex: 1, transaction, previouslyCommittedBatches: 0 })
    expect(tx).not.toContain("commit")
  }
})

test("an opt-in row budget still checks the final parameter count after rendering", async () => {
  const flags = Table.make("flags", {
    id: Column.int(), note: Column.text().pipe(Column.nullable), enabled: Column.boolean()
  })
  const budget = { maxParameters: 1, checkRowWidth: true } as const
  const rows = [{ id: 1, note: null, enabled: true }]
  const log: string[] = []
  await Effect.runPromise(Bulk.insert(flags, rows, budget).pipe(client(log, (_, params) => {
    expect(params).toEqual([1])
    return Effect.succeed([])
  })))
  const failed = await Effect.runPromise(Bulk.insert(flags, rows, {
    ...budget, returning: { n: Query.literal(7) }
  }).pipe(client(log), Effect.flip))
  expect(failed).toMatchObject({ reason: "parameter-limit-exceeded", maxParameters: 1, rowIndex: 0 })
  expect(log).toEqual(["begin", "write", "commit", "begin", "rollback"])
})

test("an upstream SQL failure retains its identity and never flushes a partial batch", async () => {
  const log: string[] = []
  const cause = new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause: { code: "23505" } }) })
  const error = await Effect.runPromise(Stream.make(item(1), item(2), item(3)).pipe(
    Stream.concat(Stream.fail(cause)), Stream.run(Bulk.insertSink(entries, { batchSize: 2 })),
    client(log), Effect.flip
  ))
  expect(error).toBe(cause)
  expect(log).toEqual(["begin", "write", "rollback"])
})

test("extra options cannot silently turn a plain insert into a destructive upsert", async () => {
  const options = { maxParameters: 10, target: ["id"], update: { label: "overwritten" } }
  const statements: string[] = []
  await Effect.runPromise(Bulk.insert(entries, [item(1)], options).pipe(client([], (sql) => {
    statements.push(sql)
    return Effect.succeed([])
  })))
  expect(statements).toHaveLength(1)
  expect(statements[0]).not.toContain("on conflict")
})

test("bulk projections and updates verify the referenced table before dispatch", async () => {
  const audit = Pg.Schema.make("audit").table("bulk_entries", { id: Column.int(), label: Column.text() })
  const log: string[] = []
  const writes: Effect.Effect<unknown, unknown, SqlClient.SqlClient>[] = [
    Bulk.insert(entries, [item(1)], { returning: { id: unsafeNever(audit.id) } }),
    Bulk.insert(entries, [item(1)], { returning: { id: unsafeNever(Query.scalar(Query.select({ id: audit.id }))) } }),
    Bulk.upsert(entries, [item(1)], { target: "id", update: { label: unsafeNever(Query.excluded(audit.label)) } }),
    Bulk.upsert(entries, [item(1)], { target: "id", update: { label: unsafeNever(audit.label) } })
  ]
  for (const write of writes) {
    const error = await Effect.runPromise(Effect.flip(write).pipe(client(log)))
    expect(error).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
  }
  expect(log).not.toContain("write")
})

test("local bindings in a nested SELECT must match the referenced schema", () => {
  const audit = Pg.Schema.make("audit").table("bulk_entries", { id: Column.int() })
  const inner = Query.select({ id: audit.id as unknown as typeof entries.id }).pipe(Query.from(entries))
  expect(() => Pg.Renderer.make().render(Query.select({ id: Query.scalar(inner) }))).toThrow(/does not belong/)
  const foreign = audit.id as unknown as typeof entries.id
  const wrapped = Query.select({ id: Query.coalesce(foreign, 0) }).pipe(Query.from(entries))
  const filtered = Query.select({ id: entries.id }).pipe(Query.from(entries), Query.where(Query.gt(foreign, 0)))
  expect(() => Pg.Renderer.make().render(wrapped)).toThrow(/does not belong/)
  expect(() => Pg.Renderer.make().render(filtered)).toThrow(/does not belong/)
})

test("bulk data rows reject scalar subqueries before dispatch", async () => {
  const source = Query.select({ id: entries.id }).pipe(Query.from(entries), Query.limit(1))
  const row = { ...item(1), id: unsafeNever(Query.scalar(source)) }
  const invalid = await Effect.runPromise(Stream.make(row).pipe(Bulk.validateRows(entries), Stream.runDrain, Effect.flip))
  expect(invalid).toMatchObject({ _tag: "BulkRowError", rowIndex: 0 })
  for (const write of [Pg.Executor.insertMany(entries, [row]), Bulk.insert(entries, [row])]) {
    const log: string[] = []
    const error = await Effect.runPromise(write.pipe(client(log), Effect.flip))
    expect(error).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row", rowIndex: 0 })
    expect(log).not.toContain("write")
  }
})
