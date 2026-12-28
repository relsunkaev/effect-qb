import type * as Effect from "effect/Effect"
import { Column, Executor, Query, Statement, Table } from "effect-qb"
import * as Inspection from "effect-qb/inspection"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Lite from "effect-qb/sqlite"

const records = Table.make("records", { id: Column.int() })
const lookup = Statement.make({ id: records.id }, ({ id }) =>
  Query.select({ id: records.id }).pipe(Query.from(records), Query.where(Query.eq(records.id, id))))
const compiled = Pg.Compiler.compile(lookup)
const bound = compiled.bind({ id: 1 })

for (const report of [compiled.analysis, bound.analysis, My.Compiler.compile(lookup).analysis,
  Lite.Compiler.compile(lookup).bind({ id: 2 }).analysis]) {
  const analysis: Query.QueryAnalysis = report
  Inspection.check(analysis, { dialect: "postgres" })
  // @ts-expect-error reports used for execution cannot be changed by a policy
  report.capabilities.push("write")
  // @ts-expect-error a policy must not rewrite the physical table
  report.tables[0]!.physicalName = "other"
}

const reader = Pg.Executor.make().pipe(Executor.withPolicy(Inspection.allows({ dialect: "postgres" })))
const result = reader.execute(bound)
const decoded = compiled.projection.decode(bound, { id: 1 })
const rows: Effect.Success<typeof result> = [decoded]
void rows
// @ts-expect-error bound artifacts retain their execution dialect
My.Executor.make().execute(bound)
// @ts-expect-error an analysis has no SQL or bound values
reader.execute(compiled.analysis)
// @ts-expect-error a compiled statement requires binding before execution
reader.execute(compiled)
