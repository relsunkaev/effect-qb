import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { Column, Executor, Query, Statement, Table } from "#standard"
import * as Pg from "#postgres"
import * as My from "#mysql"
import * as Lite from "#sqlite"

const records = Table.make("records", { id: Column.int() })
const lookup = () => Statement.make({ id: records.id }, ({ id }) =>
  Query.select({ id: records.id }).pipe(Query.from(records), Query.where(Query.eq(records.id, id))))

test("fixed SQL bindings isolate a driver's parameter array from later invocations", () => {
  const compiled = My.Compiler.compile(Query.select({ id: Query.literal(7) }))
  const first = compiled.bind()
  // A JavaScript adapter may consume its positional arguments destructively.
  Array.prototype.pop.call(first.params)
  const next = compiled.bind()
  expect(next.params).toEqual([7])
  expect(next.projection).toBe(first.projection)
  expect(next.analysis).toBe(first.analysis)
})

test("bound and prepared operations use the frozen analysis that produced their SQL", () => {
  const source = lookup()
  const compiled = Pg.Compiler.compile(source)
  const bound = compiled.bind({ id: 1 })
  expect(compiled.analysis).toEqual(Query.analyze(source.plan))
  expect(bound.analysis).toBe(compiled.analysis)
  expect(Object.isFrozen(compiled.analysis)).toBeTrue()
  expect(Object.isFrozen(compiled.analysis.tables[0])).toBeTrue()
  expect(Object.isFrozen(compiled.analysis.capabilities)).toBeTrue()

  // After compilation, execution must not consult the source AST again.
  Object.defineProperty(source.plan, Symbol.for("effect-qb/QueryAst"), {
    get() { throw new Error("revisited source plan") }
  })
  const reports: Query.QueryAnalysis[] = []
  const executor = Pg.Executor.make({
    driver: Pg.Executor.driver((query) => Effect.succeed([{ id: query.params[0] }]))
  }).pipe(Executor.withPolicy((report) => {
    reports.push(report)
    return true
  }))
  const prepared = executor.prepare(compiled)
  expect(Effect.runSync(executor.execute(bound))).toEqual([{ id: 1 }])
  expect(Effect.runSync(prepared.executeResult({ id: 2 })).rows).toEqual([{ id: 2 }])
  expect(Effect.runSync(Stream.runCollect(prepared.stream({ id: 3 })))).toEqual([{ id: 3 }])
  expect(Effect.runSync(executor.explain(bound))).toEqual([{ id: 1 }])
  expect(reports).toHaveLength(4)
  for (const report of reports) expect(report).toBe(compiled.analysis)
})

test("lazy compilation shares the original analysis, while policies run again for every execution", () => {
  const reports: Query.QueryAnalysis[] = []
  let granted = true
  const prepared = Lite.Executor.make({
    driver: Lite.Executor.driver((query) => Effect.succeed([{ id: query.params[0] }]))
  }).pipe(Executor.withPolicy((analysis) => {
    reports.push(analysis)
    return granted
  })).prepare(lookup())
  expect(Effect.runSync(prepared.execute({ id: 1 }))).toEqual([{ id: 1 }])
  granted = false
  expect(Effect.runSync(Effect.flip(prepared.execute({ id: 2 })))).toMatchObject({ _tag: "QueryPolicyError" })
  granted = true
  expect(Effect.runSync(Stream.runCollect(prepared.stream({ id: 3 })))).toEqual([{ id: 3 }])
  expect(reports).toHaveLength(3)
  expect(reports[1]).toBe(reports[0])
  expect(reports[2]).toBe(reports[0])
})

test("driver errors retain their type without reanalyzing the original plan", () => {
  const source = lookup()
  const bound = Pg.Compiler.compile(source).bind({ id: 1 })
  const executor = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    Object.defineProperty(source.plan, Symbol.for("effect-qb/QueryAst"), {
      get() { throw new Error("revisited source plan") }
    })
    return Effect.fail({ code: "40001" })
  }) })
  const error = Effect.runSync(Effect.flip(executor.execute(bound)))
  expect(error).toBeInstanceOf(Pg.Errors.SerializationFailureError)
})

test("invalid plans fail through the Effect error channel before running a driver", () => {
  const malformed = {} as never
  const unexpected = () => { throw new Error("driver should not be called") }
  const pg = Pg.Executor.make({ driver: Pg.Executor.driver(unexpected) })
  const mysql = My.Executor.make({ driver: My.Executor.driver(unexpected) })
  const sqlite = Lite.Executor.make({ driver: Lite.Executor.driver(unexpected) })
  const check = <E>(operation: Effect.Effect<unknown, E>) =>
    expect(Effect.runSync(Effect.flip(operation))).toMatchObject({ _tag: "QueryRenderError" })
  check(pg.execute(malformed))
  check(mysql.executeResult(malformed))
  check(Stream.runCollect(sqlite.stream(malformed)))
  check(pg.explain(malformed))
})

test("incomplete selections and inserts fail before the renderer or driver is called", () => {
  const unbound = Query.select({ id: records.id })
  const pending = Query.insert(records)
  const missing = Query.insert(records, {} as never)
  const extra = Table.make("extra", { id: Column.int(), label: Column.text() })
  const partial = Query.insert(extra, { id: 1 } as never)
  let calls = 0
  const pg = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) })
  const fromTarget = Query.from(unbound)(pending as never)
  const selfReference = Query.insert(records, { id: records.id } as never)
  const plans = [unbound, pending, missing, partial, fromTarget, selfReference, Query.select({ found: Query.exists(unbound) })]
  for (const plan of plans) {
    const failed = Effect.runSyncExit(pg.execute(plan as never))
    expect(failed._tag).toBe("Failure")
    expect(() => My.Renderer.make().render(plan as never)).toThrow(/(Missing required insert|Unbound source)/)
    expect(Effect.runSync(Effect.flip(Lite.Compiler.compileEffect(plan as never))))
      .toMatchObject({ _tag: "QueryRenderError" })
  }
  expect(calls).toBe(0)
  expect(Query.analyze(unbound).dependencies[0]!.sourceScope).toBeUndefined()
  expect(Query.analyze(partial).incompleteInsert).toEqual({ scope: 0, table: "extra", columns: ["label"] })
  const merge = Query.merge(extra, records, Query.eq(extra.id, records.id), {
    whenNotMatched: { values: { id: records.id } as never }
  })
  expect(() => Pg.Compiler.compile(merge as never)).toThrow(/Missing required insert.*extra.*label/)
})

test("nested inserts require values while correlated selects resolve outer aliases", () => {
  const incomplete = Query.insert(records, {} as never).pipe(Query.returning({ id: records.id }), Query.with("new_rows"))
  const invalid = Query.select({ id: incomplete.id }).pipe(Query.from(incomplete))
  expect(() => Pg.Compiler.compile(invalid)).toThrow(/Missing required insert.*records.*id/)
  const outer = Table.alias(records, "outer_rows")
  const inner = Table.alias(records, "inner_rows")
  const child = Query.select({ id: inner.id }).pipe(Query.from(inner), Query.where(Query.eq(inner.id, outer.id)))
  const correlated = Query.select({ found: Query.exists(child) }).pipe(Query.from(outer))
  expect(Pg.Compiler.compile(correlated).sql).toContain('"outer_rows"."id"')
})

test("default, generated and supplied insert values stay valid", () => {
  const audit = Table.make("audit", {
    id: Column.int().pipe(Pg.Column.identityAlways),
    sequence: Column.int().pipe(Pg.Column.identityByDefault),
    label: Column.text().pipe(Column.default(Query.literal("new"))),
    note: Column.text().pipe(Column.nullable),
    derived: Column.int().pipe(Column.generated(Query.literal(1)))
  })
  const implicit = Query.insert(audit)
  expect(Pg.Compiler.compile(implicit).sql).toContain("default values")
  expect(Pg.Compiler.compile(Query.createTable(audit)).sql).toContain("generated always")
  const source = Query.select({ id: records.id }).pipe(Query.from(records))
  const fromQuery = Query.insert(records).pipe(Query.from(source))
  const fromValues = Query.insert(records).pipe(Query.from(Query.values([{ id: 1 }] as const)))
  const fromArrays = Query.insert(records).pipe(Query.from(Query.unnest({ id: [2] }, "batch")))
  expect(Lite.Compiler.compile(fromQuery).sql).toContain("select")
  expect(My.Compiler.compile(fromValues).bind().params).toEqual([1])
  expect(Pg.Compiler.compile(fromArrays).sql).toContain("unnest")
})

test("caller edits cannot change a previously validated selection or its returning clause", () => {
  const fields = { info: { id: Query.literal(1) } }
  const read = Query.select(fields)
  const write = Query.insert(records, { id: 1 }).pipe(Query.returning(fields))
  const renderer = Pg.Renderer.make()
  const before = renderer.render(read)
  const returning = renderer.render(write)
  Object.assign(fields.info, { id: records.id })
  expect(renderer.render(read)).toEqual(before)
  expect(renderer.render(write)).toEqual(returning)
  expect(Pg.Compiler.compile(read).sql).toEqual(before.sql)
  expect(Query.analyze(read).dependencies).toEqual([])
})
