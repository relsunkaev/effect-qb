import { expect, test } from "bun:test"
import { Function, Query } from "#standard"
import * as Pg from "#postgres"
import { runPostgres } from "./helpers.ts"

test("PostgreSQL resolves parameterized series and decodes every value, including fractional steps", async () => {
  const series = Pg.Query.generateSeries(1, 2, 0.5, "steps")
  const plan = Query.select({ value: series.value }).pipe(Query.from(series))
  const rows = await runPostgres(Pg.Executor.make().execute(plan))
  expect(rows).toEqual([{ value: 1 }, { value: 1.5 }, { value: 2 }])
})

test("PostgreSQL compares projected numbers numerically and matches grouped expressions", async () => {
  const ten = Query.select({ n: Query.literal(10) }).pipe(Query.with("ten"))
  const plan = Query.select({ value: Function.add(ten.n, 0.5), count: Function.count(ten.n) }).pipe(
    Query.from(ten),
    Query.where(Query.gt(ten.n, 9)),
    Query.groupBy(Function.add(ten.n, 0.5))
  )
  const rows = await runPostgres(Pg.Executor.make().execute(plan))
  expect<unknown>(rows).toEqual([{ value: 10.5, count: "1" }])
})
