import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { Column, Executor, Query as Q, Statement, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Lite from "#sqlite"

const users = Table.make("users", { id: Column.int() })
const read = Q.select({ id: users.id }).pipe(Q.from(users))
const byId = Statement.make({ id: users.id }, ({ id }) => read.pipe(Q.where(Q.eq(users.id, id))))
const write = Q.delete(users)
const compileRead = () => Pg.Compiler.compile(read)
const removed = write.pipe(Q.returning({ id: users.id }), Q.with("removed"))
const nested = Q.select({ id: removed.id }).pipe(Q.from(removed))
const fail = <E>(effect: Effect.Effect<unknown, E>) => Effect.runSync(Effect.flip(effect))

test("render failures are lazy and retryable in every execution path", () => {
  const renderer = Pg.Renderer.make()
  let attempts = 0
  let calls = 0
  const problem = new Error("render failed")
  const executor = Pg.Executor.make({
    renderer: {
      ...renderer,
      render(plan) {
        if (++attempts <= 4) throw problem
        return renderer.render(plan)
      }
    },
    driver: Pg.Executor.driver(() => {
      calls++
      return Effect.succeed([{ id: 1 }])
    })
  })
  const prepared = executor.prepare(read)
  const explain = executor.explain(read)
  expect(attempts).toBe(0)
  for (const op of [prepared.execute, prepared.executeResult, Stream.runCollect(prepared.stream), explain]) {
    expect(fail(op)).toMatchObject({ _tag: "QueryRenderError", cause: problem })
  }
  expect(calls).toBe(0)
  expect(Effect.runSync(prepared.execute)).toEqual([{ id: 1 }])
  expect(Effect.runSync(executor.execute(read))).toEqual([{ id: 1 }])
  expect(attempts).toBe(5)
})

test("read-only checks precede the driver even when callers erase types", () => {
  let calls = 0
  const original = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) })
  const reader = original.pipe(Executor.readOnly)
  for (const query of [write, nested, Q.createTable(users), read.pipe(Q.lock("update")), Pg.Compiler.compile(write).bind()]) {
    expect(fail(reader.execute(query as never))).toMatchObject({ _tag: "QueryPolicyError", policy: "readOnly" })
  }
  expect(fail(reader.prepare(Pg.Compiler.compile(write) as unknown as ReturnType<typeof compileRead>).execute)).toMatchObject({ policy: "readOnly" })
  expect(fail(reader.executeResult(write as never))).toMatchObject({ policy: "readOnly" })
  expect(fail(reader.explain(nested as never))).toMatchObject({ policy: "readOnly" })
  expect(fail(Stream.runCollect(reader.stream(nested as never)))).toMatchObject({ policy: "readOnly" })
  expect(calls).toBe(0)
  Effect.runSync(original.execute(write))
  expect(calls).toBe(1)
})

test("mutation filtering covers dynamic empty conditions, nested deletes and prepared writes", () => {
  let calls = 0
  const executor = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) }).pipe(Executor.requireMutationFilter)
  expect(fail(executor.execute(write))).toMatchObject({ policy: "requireMutationFilter" })
  expect(fail(executor.execute(nested))).toMatchObject({ policy: "requireMutationFilter" })
  expect(fail(executor.prepare(write.pipe(Q.where(Q.andAll([])))).executeResult)).toMatchObject({
    policy: "requireMutationFilter"
  })
  expect(fail(executor.execute(Q.update(users, { id: 1 })))).toMatchObject({ policy: "requireMutationFilter" })
  const all = Q.update(users, { id: 1 }).pipe(Q.where(Q.eq(users.id, users.id)))
  expect(fail(executor.execute(Pg.Compiler.compile(all).bind()))).toMatchObject({ policy: "requireMutationFilter" })
  expect(calls).toBe(0)
  Effect.runSync(executor.execute(Pg.Compiler.compile(all.pipe(Q.allowAllRows)).bind()))
  Effect.runSync(executor.execute(write.pipe(Q.where(Q.eq(users.id, 1)))))
  expect(calls).toBe(2)
})

test("allowAllRows preserves SQL and inspection and only satisfies the mutation filter", () => {
  let calls = 0
  const guarded = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) }).pipe(Executor.requireMutationFilter)
  const renderer = Pg.Renderer.make()
  for (const original of [write, Q.update(users, { id: 1 }), Q.truncate(users)]) {
    const approved = original.pipe(Q.allowAllRows)
    expect(approved).not.toBe(original)
    expect(renderer.render(approved).sql).toEqual(renderer.render(original).sql)
    const [mutation] = Q.analyze(original).unboundedMutations
    expect(mutation?.allowAllRows).toBeUndefined()
    expect(Q.analyze(approved).unboundedMutations).toEqual([{ ...mutation, allowAllRows: true }])
    expect(fail(guarded.execute(original))).toMatchObject({ policy: "requireMutationFilter" })
    Effect.runSync(guarded.execute(approved))
  }
  const approved = write.pipe(Q.allowAllRows, Q.where(Q.andAll([])))
  const bound = Pg.Compiler.compile(approved).bind()
  Effect.runSync(guarded.prepare(bound).execute)
  const reader = guarded.pipe(Executor.readOnly)
  expect(fail(reader.execute(bound as never))).toMatchObject({ policy: "readOnly" })
  const strict = guarded.pipe(Executor.withPolicy(q => q.unboundedMutations.length === 0, "strict"))
  expect(fail(strict.prepare(approved).execute)).toMatchObject({ policy: "strict" })
  expect(calls).toBe(4)
  for (const other of [read, nested, Q.insert(users, { id: 1 }), Q.dropTable(users), bound, undefined]) {
    expect(() => Q.allowAllRows(other as never)).toThrow(/allowAllRows/)
  }
})

test("full-table intent can be conditional and leaves an existing filter intact", () => {
  const filtered = write.pipe(Q.where(Q.eq(users.id, 2)))
  const guarded = My.Executor.make({ driver: My.Executor.driver(() => Effect.succeed([])) })
    .pipe(Executor.requireMutationFilter)
  const purge = (enabled: boolean) => write.pipe(Q.when(enabled, Q.allowAllRows))
  Effect.runSync(guarded.execute(purge(true)))
  expect(fail(guarded.execute(purge(false)))).toMatchObject({ policy: "requireMutationFilter" })
  const renderer = My.Renderer.make()
  const approved = Q.allowAllRows(filtered)
  expect(Q.analyze(approved).unboundedMutations).toEqual([])
  expect(renderer.render(approved)).toEqual(renderer.render(filtered))
})

test("outer and nested mutations require independent full-table intent", () => {
  const log = Table.make("log", { id: Column.int() })
  const cleanup = Q.delete(log)
  const approved = write.pipe(Q.allowAllRows, Q.returning({ id: users.id }), Q.with("approved"))
  let calls = 0
  const guarded = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) }).pipe(Executor.requireMutationFilter)
  const outerOnly = cleanup.pipe(Q.allowAllRows, Q.where(Q.exists(nested)))
  const child = Q.select({ id: approved.id }).pipe(Q.from(approved))
  const innerOnly = cleanup.pipe(Q.where(Q.exists(child)))
  for (const query of [outerOnly, innerOnly]) {
    const info = Q.analyze(query)
    expect(info.unboundedMutations).toHaveLength(2)
    expect(info.unboundedMutations.filter(write => write.allowAllRows)).toHaveLength(1)
    expect(fail(guarded.prepare(query).execute)).toMatchObject({ policy: "requireMutationFilter" })
  }
  Effect.runSync(guarded.execute(innerOnly.pipe(Q.allowAllRows)))
  expect(calls).toBe(1)
})

test("mutation filters reject complements across OR lists, negations and nested writes", () => {
  const records = Table.make("records", {
    id: Column.int(), active: Column.boolean(), score: Column.int().pipe(Column.nullable)
  })
  const id = Q.eq(records.id, 1)
  const other = Q.eq(records.id, 3)
  const score = Q.eq(records.score, 1)
  const random = Pg.Function.call("random_number", records.id)
  const write = Q.delete(records)
  for (const predicate of [
    Q.orAll([id, other, Q.neq(records.id, 1)]),
    Q.orAll([id, Q.orAll([other, Q.not(id)])]),
    Q.or(id, Q.andAll([Q.not(id)])),
    Q.or(Q.and(id, Q.andAll([])), Q.not(id)),
    Q.or(id, Q.and(Q.not(id), Q.not(Q.orAll([])))),
    Q.or(id, Q.and(Q.not(id), Q.andAll([Q.andAll([])]))),
    Q.not(Q.and(id, Q.not(id))),
    Q.or(records.active, Q.not(records.active)),
    Q.or(Q.lt(records.id, 1), Q.lte(Q.literal(1), records.id)),
    Q.orAll([Q.isNull(records.score), other, Q.isNotNull(records.score)]),
    Q.orAll([Q.isDistinctFrom(records.score, 2), other, Q.isNotDistinctFrom(records.score, 2)])
  ]) {
    expect(Q.analyze(write.pipe(Q.where(predicate))).unboundedMutations).toHaveLength(1)
  }
  for (const predicate of [
    Q.in(records.score, records.score),
    Q.between(records.score, records.score, records.score),
    Q.exists(Q.select({ id: records.id }).pipe(Q.where(id))),
    Q.or(score, Q.not(score)), // both terms can be SQL NULL
    Q.or(id, Q.and(Q.not(id), other)), // the conjunction still excludes rows
    Q.or(id, Q.and(Q.not(id), Q.orAll([]))),
    Q.or(id, Q.and(Q.not(id), Q.not(Q.andAll([])))),
    Q.or(Q.isNull(random), Q.isNotNull(random)) // separate invocations may differ
  ]) {
    expect(Q.analyze(write.pipe(Q.where(predicate))).unboundedMutations).toEqual([])
  }
  const removed = write.pipe(Q.where(Q.or(id, Q.not(id))), Q.returning({ id: records.id }), Q.with("removed"))
  const nested = Q.select({ id: removed.id }).pipe(Q.from(removed))
  const executor = Pg.Executor.make({ driver: Pg.Executor.driver(() => Effect.die("unexpected driver call")) })
    .pipe(Executor.requireMutationFilter)
  expect(fail(executor.prepare(nested).execute)).toMatchObject({ _tag: "QueryPolicyError" })
})

test("prepared deletes reject self-membership and unconditional correlated EXISTS", async () => {
  const single = Q.select({ id: users.id })
  const rows = await Effect.runPromise(Effect.gen(function*() {
    const executor = Lite.Executor.make().pipe(Executor.requireMutationFilter)
    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.insert(users, { id: 1 }))
    yield* executor.execute(Q.insert(users, { id: 2 }))
    for (const predicate of [
      Q.in(users.id, users.id), Q.in(users.id, 4, users.id), Q.not(Q.notIn(users.id, users.id)),
      Q.between(users.id, users.id, users.id), Q.exists(single), Q.inSubquery(users.id, single)
    ]) {
      const result = yield* Effect.flip(executor.prepare(write.pipe(Q.where(predicate))).execute)
      expect(result).toMatchObject({ _tag: "QueryPolicyError", policy: "requireMutationFilter" })
    }
    yield* executor.execute(write.pipe(Q.where(Q.not(Q.exists(single)))))
    yield* executor.execute(write.pipe(Q.where(Q.exists(single.pipe(Q.where(Q.eq(users.id, 1)))))))
    return yield* executor.execute(read)
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
  expect(rows).toEqual([{ id: 2 }])
})

test("empty IN lists from untyped callers follow SQLite's truth table", async () => {
  const values = [] as unknown as [number]
  const inside = Q.in(users.id, ...values)
  const outside = Q.notIn(users.id, ...values)
  const result = await Effect.runPromise(Effect.gen(function*() {
    const executor = Lite.Executor.make().pipe(Executor.requireMutationFilter)
    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.insert(users, { id: 1 }))
    yield* executor.execute(write.pipe(Q.where(inside)))
    yield* executor.execute(write.pipe(Q.where(Q.not(outside))))
    const excluded = yield* Effect.flip(executor.execute(write.pipe(Q.where(outside))))
    const negated = yield* Effect.flip(executor.execute(write.pipe(Q.where(Q.not(inside)))))
    return { excluded, negated, rows: yield* executor.execute(read) }
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
  expect(result).toMatchObject({
    excluded: { _tag: "QueryPolicyError" }, negated: { _tag: "QueryPolicyError" }, rows: [{ id: 1 }]
  })
})

test("prepared mutation checks compare parameter identities and preserve filtered writes", async () => {
  const all = Statement.make({ id: users.id }, ({ id }) =>
    write.pipe(Q.where(Q.or(Q.eq(users.id, id), Q.not(Q.eq(users.id, id))))))
  const subset = Statement.make({ a: users.id, b: users.id }, ({ a, b }) =>
    write.pipe(Q.where(Q.or(Q.eq(users.id, a), Q.neq(users.id, b)))))
  const result = await Effect.runPromise(Effect.gen(function*() {
    const executor = Lite.Executor.make().pipe(Executor.requireMutationFilter)
    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.insert(users, { id: 1 }))
    yield* executor.execute(Q.insert(users, { id: 2 }))
    const error = yield* Effect.flip(executor.prepare(Lite.Compiler.compile(all)).executeResult({ id: 1 }))
    const before = yield* executor.execute(read.pipe(Q.orderBy(users.id)))
    yield* executor.prepare(subset).execute({ a: 1, b: 2 })
    return { error, before, after: yield* executor.execute(read) }
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
  expect(result).toMatchObject({
    error: { _tag: "QueryPolicyError", policy: "requireMutationFilter" },
    before: [{ id: 1 }, { id: 2 }], after: [{ id: 2 }]
  })
})

test("mutation filters respect literal encoders and SQL collation order", () => {
  const mapped = Table.make("users", {
    id: Column.int().pipe(Column.driverValueMapping({ toDriver: (value) => Number(value) + 1 }))
  })
  const different = write.pipe(Q.where(Q.or(Q.eq(users.id, 1), Q.neq(mapped.id, 1))))
  expect(Lite.Renderer.make().render(different).params).toEqual([1, 2])
  expect(Q.analyze(different).unboundedMutations).toEqual([])

  const words = Table.make("words", { a: Column.text(), b: Column.text() })
  const swapped = Q.delete(words).pipe(Q.where(Q.or(Q.eq(words.a, words.b), Q.neq(words.b, words.a))))
  const db = new Database(":memory:")
  try {
    db.run("create table words (a text not null collate binary, b text not null collate nocase)")
    db.run("insert into words values ('A', 'a'), ('a', 'a')")
    expect(db.run(Lite.Renderer.make().render(swapped).sql).changes).toBe(1)
    expect(Q.analyze(swapped).unboundedMutations).toEqual([])
  } finally {
    db.close()
  }
})

test("reusing a bound query isolates each driver's positional arguments", () => {
  const bound = Pg.Compiler.compile(byId).bind({ id: 2 })
  const executor = Pg.Executor.make({
    driver: Pg.Executor.driver((query) => Effect.sync(() => [{ id: Array.prototype.pop.call(query.params) }]))
  })
  const prepared = executor.prepare(bound)
  expect(Effect.runSync(executor.execute(bound))).toEqual([{ id: 2 }])
  expect(Effect.runSync(prepared.execute)).toEqual([{ id: 2 }])
  expect(Effect.runSync(prepared.executeResult).rows).toEqual([{ id: 2 }])
  expect(Effect.runSync(Stream.runCollect(prepared.stream))).toEqual([{ id: 2 }])
  expect(Effect.runSync(executor.explain(bound))).toEqual([{ id: 2 }])
  expect(bound.params).toEqual([2])
})

test("prepared SQLite calls share SQL, bind independently and observe counts without input values", async () => {
  const db = new Database(":memory:")
  try {
    db.exec("create table users (id integer); insert into users values (41781), (41782)")
    const events: Executor.ExecutionEvent[] = []
    const executor = Lite.Executor.make({
      driver: Lite.Executor.driver(({ sql, params }) =>
        Effect.sync(() => db.query<Lite.Executor.FlatRow, number[]>(sql).all(...params.map(Number))))
    }).pipe(
      Executor.withObserver(() => { throw new Error("observer failed") }),
      Executor.withObserver((event) => events.push(event)),
      Executor.readOnly,
      Executor.withPolicy((analysis) => analysis.parameters < 2, "small")
    )
    const prepared = executor.prepare(byId)
    const left = prepared.execute({ id: 41781 })
    const right = prepared.executeResult({ id: 41782 })
    expect(events).toEqual([])
    expect(await Effect.runPromise(Effect.all([left, right], { concurrency: 2 }))).toEqual([
      [{ id: 41781 }], { rows: [{ id: 41782 }] }
    ])
    expect(events.filter((event) => event.stage === "compiled").map((event) => event.cached)).toEqual([false, true])
    expect(events.filter((event) => event.operation === "execute").map((event) => event.stage))
      .toEqual(["start", "compiled", "bound", "executing", "decoded", "success"])
    expect(events.find((event) => event.stage === "bound")?.parameterCount).toBe(1)
    expect(events.find((event) => event.stage === "decoded")?.rowCount).toBe(1)
    expect(JSON.stringify(events)).not.toContain("4178")
    const bad = fail(prepared.execute({ id: "not a number" } as never))
    expect(bad).toMatchObject({ _tag: "ParameterEncodingError", parameter: "id" })
    expect(events.at(-1)?.stage).toBe("failure")
    const twice = read.pipe(Q.where(Q.or(Q.eq(users.id, 1), Q.eq(users.id, 2))))
    expect(fail(executor.execute(twice))).toMatchObject({ policy: "small" })
  } finally {
    db.close()
  }
})

test("MySQL streams reset row offsets and use current bindings for failures", () => {
  const events: Executor.ExecutionEvent[] = []
  const executor = My.Executor.make({
    driver: My.Executor.driver({
      execute: () => Effect.succeed([]),
      stream: () => Stream.concat(Stream.make({ id: 1 }, { id: 2 }), Stream.make({}))
    })
  }).pipe(Executor.withObserver((event) => events.push(event)))
  const prepared = executor.prepare(My.Compiler.compile(byId))
  for (const id of [11, 22]) {
    const error = fail(Stream.runCollect(prepared.stream({ id })))
    expect(error).toMatchObject({ _tag: "RowDecodeError", rowIndex: 2, query: { params: [id] } })
    expect(events.at(-1)?.stage).toBe("failure")
  }
})

test("tracing wraps driver work and uses only the SQL operation and dialect as database attributes", () => {
  const seen: string[] = []
  const executor = Pg.Executor.make({
    driver: Pg.Executor.driver(() => Effect.map(Effect.currentSpan, (span) => {
      seen.push(span.name)
      expect(span.attributes.get("db.system.name")).toBe("postgres")
      expect(span.attributes.get("db.operation.name")).toBe("select")
      expect(span.attributes.has("db.query.text")).toBe(false)
      return []
    }))
  }).pipe(Executor.withTracing("application.read"))
  Effect.runSync(executor.execute(read))
  Effect.runSync(Stream.runCollect(executor.stream(read)))
  expect(seen).toEqual(["application.read", "application.read"])
})

test("interrupted Effects and stream subscriptions finish observation exactly once", () => {
  const events: Executor.ExecutionEvent[] = []
  const executor = Pg.Executor.make({ driver: Pg.Executor.driver(() => Effect.interrupt) }).pipe(
    Pg.Executor.withObserver((event) => events.push(event))
  )
  Effect.runSyncExit(executor.execute(read))
  Effect.runSyncExit(Stream.runCollect(executor.stream(read)))
  expect(events.filter((event) => event.stage === "interrupted").map((event) => event.operation))
    .toEqual(["execute", "stream"])
  expect(events.some((event) => event.stage === "failure" || event.stage === "success")).toBe(false)
})

test("rejected asynchronous observations cannot surface as unhandled rejections after success", async () => {
  const observed: string[] = []
  const executor = Pg.Executor.make({ driver: Pg.Executor.driver(() => Effect.succeed([])) }).pipe(
    Executor.withObserver(async ({ stage, operation }) => {
      if (stage === "success") {
        await Promise.resolve()
        observed.push(operation)
        throw new Error("diagnostic sink failed")
      }
    })
  )
  expect(await Effect.runPromise(executor.execute(write))).toEqual([])
  expect(await Effect.runPromise(Stream.runCollect(executor.stream(read)))).toEqual([])
  const invalid = executor.pipe(Executor.withPolicy((async () => {
    throw new Error("expected a synchronous policy")
  }) as never))
  expect(fail(invalid.execute(read))).toMatchObject({ _tag: "QueryPolicyError" })
  // Give Bun's unhandled rejection hook a turn to fail the test.
  await Bun.sleep(0)
  expect(observed).toEqual(["execute", "stream"])
})

test("policies apply to custom executors and a throwing policy fails closed", () => {
  const cause = new Error("policy is unavailable")
  let calls = 0
  const executor = Pg.Executor.custom(() => {
    calls++
    return Effect.succeed([])
  }).pipe(Executor.withPolicy(() => { throw cause }, "access"))
  expect(fail(executor.execute(read))).toEqual({
    _tag: "QueryPolicyError", policy: "access", statement: "select", cause
  })
  expect(calls).toBe(0)
})

test("wrong-dialect prepared and bound inputs fail before reaching the driver", () => {
  let calls = 0
  const executor = My.Executor.make({ driver: My.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) })
  const compiled = Pg.Compiler.compile(byId)
  const mysql = My.Compiler.compile(byId)
  const wrong = compiled as unknown as typeof mysql
  expect(fail(executor.prepare(wrong).execute({ id: 1 }))).toMatchObject({ _tag: "QueryRenderError" })
  expect(fail(executor.execute(wrong.bind({ id: 1 })))).toMatchObject({ _tag: "QueryRenderError" })
  expect(calls).toBe(0)
})

test("the generic driver path supports statements and EXPLAIN with bound parameters", () => {
  const sql: string[] = []
  const driver = Pg.Executor.driver((query) => {
    sql.push(query.sql)
    return Effect.succeed([{ id: query.params[0] }])
  })
  const executor = Executor.fromDriver(Pg.Renderer.make(), driver)
  expect(Effect.runSync(executor.prepare(byId).execute({ id: 37 }))).toEqual([{ id: 37 }])
  const bound = Pg.Compiler.compile(byId).bind({ id: 41 })
  expect(Effect.runSync(executor.explain(bound))).toEqual([{ id: 41 }])
  expect(sql[1]).toStartWith("explain ")
})

test("generic executors decode driver rows and reject absent columns in every result path", () => {
  const orders = Table.make("orders", {
    data: Column.json(Schema.Struct({ amount: Schema.NumberFromString }))
  })
  const plan = Q.select({ data: orders.data }).pipe(Q.from(orders))
  const raw = { data: { amount: "42" } }
  const decoded = { data: { amount: 42 } }
  const make = (row: Pg.Executor.FlatRow) => Executor.fromDriver(
    Pg.Renderer.make(), Pg.Executor.driver(() => Effect.succeed([row]))
  ).prepare(plan)
  const valid = make(raw)
  expect(Effect.runSync(valid.execute)).toEqual([decoded])
  expect(Effect.runSync(valid.executeResult)).toEqual({ rows: [decoded] })
  expect(Effect.runSync(Stream.runCollect(valid.stream))).toEqual([decoded])
  const invalid = make({})
  for (const op of [invalid.execute, invalid.executeResult, Stream.runCollect(invalid.stream)]) {
    expect(fail(op)).toMatchObject({ _tag: "RowDecodeError", projection: { alias: "data" } })
  }
})

test("generic and dialect SQLite streams both use the client's buffered result", async () => {
  const lookup = Statement.make({ id: Column.int() }, ({ id }) => Q.select({ id }))
  const generic = Executor.fromSqlClient(Lite.Renderer.make()).prepare(lookup)
  const dialect = Lite.Executor.make().prepare(lookup)
  const rows = await Effect.runPromise(Effect.all([
    Stream.runCollect(generic.stream({ id: 11 })),
    Stream.runCollect(dialect.stream({ id: 22 }))
  ]).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
  expect(rows).toEqual([[{ id: 11 }], [{ id: 22 }]])
})

test("plan-only callbacks cannot silently discard statement bindings", () => {
  let calls = 0
  const executor = Pg.Executor.custom(() => {
    calls++
    return Effect.succeed([])
  })
  const statement = Pg.Compiler.compile(byId)
  const bound = statement.bind({ id: 10 })
  expect(fail(executor.execute(bound as never))).toMatchObject({ _tag: "QueryRenderError" })
  expect(fail(Stream.runCollect(executor.stream(bound as never)))).toMatchObject({ _tag: "QueryRenderError" })
  expect(calls).toBe(0)
})

test("dialect drivers normalize synchronous operation failures without catching Effect defects", () => {
  const raise = (): never => { throw { code: "42601", message: "invalid SQL" } }
  const driver = Pg.Executor.driver({ execute: raise, executeResult: raise, stream: raise })
  const executor = Pg.Executor.make({ driver })
  const prepared = executor.prepare(byId)
  const input = { id: 25 }
  for (const op of [
    prepared.execute(input), prepared.executeResult(input), Stream.runCollect(prepared.stream(input)),
    executor.explain(Pg.Compiler.compile(byId).bind(input))
  ]) {
    expect(fail(op)).toMatchObject({ condition: "syntax_error", query: { params: [25] } })
  }
  const defect = Pg.Executor.make({ driver: Pg.Executor.driver(() => Effect.die("driver defect")) })
  // Effect.result captures typed failures only.
  expect(Effect.runSyncExit(Effect.result(defect.execute(read)))._tag).toBe("Failure")
})

test("driver methods retain their receiver and report affected rows", () => {
  const events: Executor.ExecutionEvent[] = []
  const handlers = {
    count: 7,
    execute() { return Effect.succeed([{ id: this.count }]) },
    stream() { return Stream.make({ id: this.count }) },
    executeResult() { return Effect.succeed({ rows: [], affectedRows: this.count }) }
  }
  const executor = Pg.Executor.make({ driver: Pg.Executor.driver(handlers) }).pipe(
    Executor.withObserver((event) => events.push(event))
  )
  expect(Effect.runSync(executor.execute(read))).toEqual([{ id: 7 }])
  expect(Effect.runSync(Stream.runCollect(executor.stream(read)))).toEqual([{ id: 7 }])
  expect(Effect.runSync(executor.executeResult(write)).affectedRows).toBe(7)
  expect(events.filter((event) => event.stage === "decoded").at(-1)).toMatchObject({
    operation: "executeResult", rowCount: 0, affectedRows: 7
  })
})

test("renderer mappings always apply as a pair when preparing and rebinding statements", () => {
  const values: unknown[] = []
  const driver = Pg.Executor.driver(({ params }) => {
    values.push(params[0])
    return Effect.succeed([{ n: params[0] }])
  })
  const statement = Statement.make({ n: Column.int() }, ({ n }) => Q.select({ n }))
  const valueMappings = {
    number: {
      toDriver: (value: unknown) => Number(value) + 10,
      fromDriver: (value: unknown) => Number(value) - 10
    }
  }
  const executor = Pg.Executor.make({ driver, valueMappings })
  const compiled = Pg.Compiler.compile(statement)
  const input = { n: 7 }
  expect(Effect.runSync(executor.prepare(statement).execute(input))).toEqual([input])
  expect(Effect.runSync(executor.prepare(compiled).execute(input))).toEqual([input])
  expect(Effect.runSync(executor.execute(compiled.bind(input)))).toEqual([input])
  const explicit = Pg.Executor.make({ driver, renderer: Pg.Renderer.make(), valueMappings })
  expect(Effect.runSync(explicit.prepare(statement).execute(input))).toEqual([input])
  const mapped = Pg.Compiler.compile(statement, Pg.Renderer.make({ valueMappings }))
  expect(Effect.runSync(explicit.execute(mapped.bind(input)))).toEqual([input])
  expect(values).toEqual([17, 7, 7, 7, 17])
})

test("the generic driver path rejects a mismatched dialect before sending SQL", () => {
  let calls = 0
  const mysql = My.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  })
  const executor = Executor.fromDriver(Pg.Renderer.make(), mysql as unknown as Pg.Executor.Driver)
  expect(fail(executor.execute(read))).toMatchObject({ _tag: "QueryRenderError" })
  expect(calls).toBe(0)
})

test("a dialect executor rejects a relabeled driver or a mismatched pair of overrides", () => {
  let calls = 0
  const mysql = My.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  })
  expect(() => Pg.Executor.driver(mysql as never)).toThrow(TypeError)
  expect(() => Pg.Executor.driver("mysql" as never, () => Effect.succeed([]))).toThrow(TypeError)
  const executor = Pg.Executor.make({
    renderer: My.Renderer.make() as unknown as Pg.Executor.Renderer,
    driver: mysql as unknown as Pg.Executor.Driver
  })
  expect(executor.dialect).toBe("postgres")
  expect(fail(executor.execute(read))).toMatchObject({ _tag: "QueryRenderError" })
  expect(calls).toBe(0)
})

test("invalid EXPLAIN options cannot activate ANALYZE or pass unknown formats to SQL", () => {
  let calls = 0
  const executor = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) })
  for (const options of [{ analyze: "false" }, { format: "unexpected" }]) {
    expect(fail(executor.explain(read, options as never))).toMatchObject({ _tag: "QueryRenderError" })
  }
  expect(calls).toBe(0)
})
