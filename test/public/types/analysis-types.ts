import { Analysis, Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const users = Table.make("users", { id: Column.int(), email: Column.text() })
const plan = Query.select({ email: users.email }).pipe(Query.from(users), Query.where(Query.eq(users.id, 9)))
const report: Query.QueryAnalysis = Query.analyze(plan)
const ordered: boolean = report.deterministicOrdering
// @ts-expect-error inspection results cannot be overwritten
report.deterministicOrdering = false
const tables: readonly Query.TableAccess[] = Analysis.tables(plan)
const dependencies: readonly Query.SourceDependency[] = Analysis.dependencies(plan)
const features: readonly Query.SqlFeature[] = report.requirements
const dialects: readonly Query.SupportedDialect[] = report.dialects
const unfiltered: readonly Query.UnboundedMutation[] = report.unboundedMutations
const projections: readonly Analysis.Projection[] = Analysis.projections(plan)

const visitor: Query.QueryVisitor = {
  parameter(event) {
    const name: string | undefined = event.name
    // @ts-expect-error traversal never passes unredacted bind values
    event.value
    // @ts-expect-error traversal metadata is immutable
    event.scope = 3
  },
  column(event) {
    const scope: number | undefined = event.sourceScope
    // @ts-expect-error an incomplete plan can have unresolved source references
    const resolved: number = event.sourceScope
  },
  mutation(event) {
    const mutation: "insert" | "update" | "delete" | "merge" | "truncate" = event.statement
    // @ts-expect-error public visitors never receive internal ASTs
    event.ast
  }
}
Query.visit(plan, visitor)
Query.analyze(Query.select({ id: users.id }))
// @ts-expect-error only query plans can be analyzed
Query.analyze(users)
// @ts-expect-error the report cannot change what a read policy sees
report.capabilities.push("write")
// @ts-expect-error public inspection results exclude expression internals
projections[0]!.expression

const next = Query.select({ id: Pg.Function.nextVal(Pg.Schema.make("audit").sequence("ids")) })
const advances: Query.CapabilitiesOfPlan<typeof next> = "write"
// @ts-expect-error simple SELECT plans do not request write capability
const read: Query.CapabilitiesOfPlan<typeof plan> = "write"
