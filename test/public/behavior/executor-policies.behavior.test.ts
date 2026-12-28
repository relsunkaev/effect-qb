import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import * as Effect from "effect/Effect"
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
  expect(calls).toBe(0)
  Effect.runSync(executor.execute(write.pipe(Q.where(Q.eq(users.id, 1)))))
  expect(calls).toBe(1)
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
