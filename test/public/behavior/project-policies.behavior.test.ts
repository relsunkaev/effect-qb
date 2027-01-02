import { expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { Checked, Column, Executor, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Lite from "effect-qb/sqlite"
import { unsafeAny } from "../../helpers/unsafe.ts"

const users = Table.make("users", { id: Column.int().pipe(Column.primaryKey), score: Column.int() })
const posts = Table.make("posts", { author: Column.int() })
const read = Q.select({ id: users.id }).pipe(Q.from(users))
const loose = Q.eq(posts.author, 7)
const link = Q.eq(posts.author, users.id)
const tied = read.pipe(Q.orderBy(users.score), Q.limit(1))
const joined = read.pipe(Q.innerJoin(posts, loose))
const many = Q.select({ id: Q.scalar(read) })
const write = Q.delete(users)
const settings = { connectedJoins: true, deterministicPagination: true, mutationFilter: true, strictScalar: true } as const
const strict = Checked.project(settings)
const failure = (effect: Effect.Effect<unknown, unknown>) => Effect.runSync(Effect.flip(effect))

test("project settings are isolated, captured once and never rewrite SQL", () => {
  const options = { connectedJoins: true }
  const { Query } = Checked.project(options)
  options.connectedJoins = false
  expect(() => read.pipe(unsafeAny(Query.innerJoin)(posts, loose))).toThrow(/connected join/)
  expect(() => Checked.project(unsafeAny({ strictScalar: "false" }))).toThrow(/strictScalar/)
  expect(() => Checked.project(unsafeAny({ typo: true }))).toThrow(/typo/)
  expect(Checked.project({}).Query.innerJoin).toBe(Q.innerJoin)
  const pg = Pg.Executor.make()
  expect(Checked.project({ strictScalar: false }).executor(pg)).toBe(pg)
  expect(() => read.pipe(Q.leftJoin(posts, loose))).not.toThrow()
  const { Query: P } = strict
  const page = read.pipe(P.orderBy(users.score), P.orderBy(users.id), P.limit(2), P.offset(1))
  const native = read.pipe(Q.orderBy(users.score), Q.orderBy(users.id), Q.limit(2), Q.offset(1))
  for (const renderer of [Pg.Renderer.make(), My.Renderer.make(), Lite.Renderer.make()]) {
    expect(renderer.render(page).sql).toBe(renderer.render(native).sql)
  }
  const independent = Q.and(loose, Q.eq(users.id, 1))
  for (const wrapped of [Q.isNotNull(independent), Q.eq(independent, true)]) {
    expect(() => read.pipe(unsafeAny(P.innerJoin)(posts, wrapped))).toThrow(/connected join/)
  }
  expect(() => read.pipe(P.innerJoin(posts, link))).not.toThrow()
  expect(() => P.scalar(read.pipe(P.where(P.eq(users.id, 1))))).not.toThrow()
  expect(() => read.pipe(unsafeAny(P.limit)(1))).toThrow(/ORDER BY/)
  expect(() => read.pipe(Q.orderBy(users.score), unsafeAny(P.offset)(4))).toThrow(/ORDER BY/)
  expect(() => unsafeAny(P.scalar)(read)).toThrow(/at most one/)
  expect(() => read.pipe(P.limit(0))).not.toThrow()
})

test("each policy rejects only its own violation before the driver", () => {
  const cases = [
    ["mutationFilter", write], ["connectedJoins", joined],
    ["strictScalar", many], ["deterministicPagination", tied]
  ] as const
  for (const [policy, rejected] of cases) {
    let calls = 0
    const db = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
      calls++
      return Effect.succeed([])
    }) }).pipe(Checked.project<Checked.Policies>({ [policy]: true }).executor)
    const execute = (plan: unknown) => unsafeAny(db).execute(plan)
    expect(failure(execute(rejected))).toMatchObject({
      _tag: "QueryPolicyError", policy: policy === "mutationFilter" ? "requireMutationFilter" : policy
    })
    expect(calls).toBe(0)
    for (const [, other] of cases) if (other !== rejected) Effect.runSync(execute(other))
    expect(calls).toBe(3)
  }
})

test("prepared, bound, streamed and nested plans use the same project policy", () => {
  let calls = 0
  const db = Pg.Executor.make({ driver: Pg.Executor.driver(() => {
    calls++
    return Effect.succeed([])
  }) }).pipe(strict.executor, Executor.withTracing())
  const statement = Statement.make({ n: users.id }, ({ n }) => read.pipe(Q.limit(n)))
  const compiled = Pg.Compiler.compile(statement)
  const pageError = { _tag: "QueryPolicyError", policy: "deterministicPagination" }
  expect(failure(unsafeAny(db).prepare(compiled).execute({ n: 4 }))).toMatchObject(pageError)
  expect(failure(unsafeAny(db).execute(compiled.bind({ n: 1 })))).toMatchObject(pageError)
  expect(failure(Stream.runCollect(unsafeAny(db).stream(tied)) as Effect.Effect<unknown, unknown>)).toMatchObject(pageError)
  expect(failure(unsafeAny(db).executeResult(many))).toMatchObject({ policy: "strictScalar" })
  expect(failure(unsafeAny(db).explain(joined))).toMatchObject({ policy: "connectedJoins" })
  const page = tied.pipe(Q.as("partial"))
  expect(failure(unsafeAny(db).execute(Q.select(page.columns).pipe(Q.from(page))))).toMatchObject(pageError)
  const inner = joined.pipe(Q.with("joined"))
  expect(failure(unsafeAny(db).execute(Q.select({ id: inner.id }).pipe(Q.from(inner))))).toMatchObject({ policy: "connectedJoins" })
  const removed = write.pipe(Q.returning({ id: users.id }), Q.with("removed"))
  expect(failure(unsafeAny(db).execute(Q.select({ id: removed.id }).pipe(Q.from(removed))))).toMatchObject({ policy: "requireMutationFilter" })
  expect(calls).toBe(0)
  Effect.runSync(db.execute(write.pipe(Q.allowAllRows)))
  Effect.runSync(db.execute(read.pipe(Q.crossJoin(posts))))
  Effect.runSync(db.execute(read.pipe(Q.innerJoin(posts, link))))
  Effect.runSync(db.execute(read.pipe(Q.where(Q.exists(tied)))))
  expect(calls).toBe(4)
})

test("SQLite project transactions apply the same policies inside savepoints", async () => {
  const db = Lite.Executor.make().pipe(strict.executor)
  const transaction = Lite.Transaction.forProject(strict)
  await Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(users))
    yield* db.execute(Q.insert(users, { id: 1, score: 9 }))
    yield* transaction(tx => tx.savepoint("point", point => Effect.gen(function*() {
      for (const [plan, policy] of [
        [write, "requireMutationFilter"], [tied, "deterministicPagination"],
        [many, "strictScalar"], [joined, "connectedJoins"]
      ] as const) {
        const problem = yield* Effect.flip(unsafeAny(point).execute(plan) as Effect.Effect<unknown, unknown>)
        expect(problem).toMatchObject({ _tag: "QueryPolicyError", policy })
      }
      const page = read.pipe(strict.Query.orderBy(users.id), strict.Query.limit(1))
      expect(yield* point.execute(page)).toEqual([{ id: 1 }])
      yield* point.execute(write.pipe(Q.where(Q.eq(users.id, 1))))
    })))
    expect(yield* db.execute(read)).toEqual([])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})
