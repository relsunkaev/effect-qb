import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Function, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import { runMysql, runPostgres } from "./helpers.ts"

test("PostgreSQL executes a parameterized CTE with no RETURNING and no FROM reference", async () => {
  const entries = Table.make("cte_entries", { id: Column.int() })
  const remove = Statement.make({ id: Column.int() }, ({ id }) => {
    const pending = Q.delete(entries).pipe(Q.where(Q.eq(entries.id, id)), Q.with("delete_one"))
    return Q.select({ marker: Q.literal(7) }).pipe(Pg.Query.withEffect(pending))
  })
  const result = await runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table cte_entries (id int) on commit drop")
    yield* sql.unsafe("insert into cte_entries values (1), (2)")
    const db = Pg.Executor.make()
    expect(yield* db.prepare(remove).execute({ id: 2 })).toEqual([{ marker: 7 }])
    expect(yield* db.execute(Q.select({ id: entries.id }).pipe(Q.from(entries)))).toEqual([{ id: 1 }])
    return yield* Effect.fail("rollback" as const)
  })).pipe(Effect.result))
  expect(Result.isFailure(result) && result.failure).toBe("rollback")
})

const seed = Q.select({ n: Q.literal(1) })
const sequence = Q.withRecursive(seed, "seq", self => Q.select({ n: Function.add(self.n, 1) }).pipe(
  Q.from(self), Q.where(Q.lt(self.n, 3)), Q.limit(2)
))
const read = Q.select({ n: sequence.n }).pipe(Q.from(sequence), Q.orderBy(sequence.n))

test("PostgreSQL applies a parenthesized LIMIT to each recursive step", async () => {
  expect(await runPostgres(Pg.Executor.make().execute(read))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
})

test("PostgreSQL and MySQL allow an independent WITH in a recursive term", async () => {
  const amount = Q.select({ value: Q.literal(1) }).pipe(Q.with("amount"))
  const series = Q.withRecursive(seed, "seq", self => Q.select({ n: Function.add(self.n, amount.value) }).pipe(
    Q.from(self), Q.crossJoin(amount), Q.where(Q.lt(self.n, 3))
  ))
  const query = Q.select({ n: series.n }).pipe(Q.from(series), Q.orderBy(series.n))
  expect(await runPostgres(Pg.Executor.make().execute(query))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
  expect(await runMysql(My.Executor.make().execute(query))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
})

test("PostgreSQL accepts a recursive input on the left of EXCEPT", async () => {
  const ascending = Q.withRecursive(seed, "bucket", self =>
    Q.except(
      Q.select({ n: Function.add(self.n, 1) }).pipe(Q.from(self), Q.where(Q.lt(self.n, 5))),
      Q.select({ n: Q.literal(4) })
    )
  )
  const query = Q.select({ n: ascending.n }).pipe(Q.from(ascending), Q.orderBy(ascending.n))
  expect(await runPostgres(Pg.Executor.make().execute(query))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
})
