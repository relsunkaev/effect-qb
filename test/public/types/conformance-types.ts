import type * as Effect from "effect/Effect"
import { Query, type Statement } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { lookup, scenarios, type Engine, type Scenario } from "../conformance/scenarios.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
type ExpectedDialects<S extends Scenario> = {
  [D in Engine]: S["supported"][D] extends true ? D : never
}[Engine]
type Cases = typeof scenarios
type Rows<K extends keyof Cases> = Query.ResultRow<Cases[K]["plan"]>
type AcceptedDialects<K extends keyof Cases> = {
  [D in Engine]: Cases[K]["plan"] extends Query.DialectCompatiblePlan<Cases[K]["plan"], D> ? D : never
}[Engine]

// Values alone cannot catch accidental widening, loss of nullability, or any.
// Describe the application-facing shape without inferring it from the plans.
type Id = { readonly id: number }
type NullableId = { readonly id: number | null }
type Flag = { readonly ok: boolean | null }
type CompositionRows = {
  direct: Flag
  alias: Flag
  derived: Id
  cte: Id
  nestedCte: Id
  exists: { readonly ok: boolean }
  scalar: NullableId
  union: Id
  conditional: Id
}
type Nested = "FullJoin" | "RightJoin" | "Intersection" | "IntersectionAll"
  | "Quantified" | "Lateral" | "Series" | "DistinctOn"
type ExpectedRows = {
  nonPostgresGrouping: Id
  nonPostgresOrdering: Id
  aggregateFilter: NullableId
  aggregateOrder: NullableId
  orderedSet: { readonly median: number | null }
  nestedCodec: {
    readonly id: number
    readonly info: { readonly label: string | null; readonly data: { readonly quantity: number } | null }
  }
  optionalAlias: { readonly id: number; readonly otherId: number | null }
  fullJoin: { readonly id: number | null; readonly otherId: number | null }
  rightJoin: { readonly id: number | null; readonly otherId: number }
  lateral: Id
  generateSeries: Id
  quantifiedComparison: Id
  intersection: Id
  intersectionAll: Id
  distinctOn: Id
  enabledFilter: Id
  disabledFilter: Id
  cteBinds: { readonly mark: "42"; readonly id: number }
  correlatedCte: Id
  rowLock: Id
  distinctLock: Id
  nestedLock: Id
  conditionalLock: Id
  disabledLock: Id
  insertReturning: { readonly id: number; readonly label: string | null }
  modifyingCte: Id
} & { [K in keyof CompositionRows as `${"matches" | "excludes"}.${K}`]: CompositionRows[K] }
  & Record<`exists${Nested}`, { readonly ok: boolean }>
type Coverage = Assert<Equal<keyof Cases, keyof ExpectedRows>>

// Conditional and set plans can produce a union of identically shaped rows.
// Check every branch individually so a single wider branch fails the case.
type Branches<Row, Expected> = Row extends unknown ? Equal<Row, Expected> : never
type Matches = {
  [K in keyof Cases]:
    Equal<Query.DialectsOf<Cases[K]["plan"]>, ExpectedDialects<Cases[K]>> extends false ? `${K} dialects` :
    Equal<AcceptedDialects<K>, ExpectedDialects<Cases[K]>> extends false ? `${K} acceptance` :
    Equal<Query.RequirementsOf<Cases[K]["plan"]>, Cases[K]["requirements"][number]> extends false ? `${K} requirements` :
    Equal<Branches<Rows<K>, ExpectedRows[K]>, true> extends false ? `${K} inference` :
    Cases[K]["rows"] extends readonly [] ? true :
    Equal<keyof Cases[K]["rows"][number], keyof Rows<K>> extends false ? `${K} columns` :
    Cases[K]["rows"][number] extends Rows<K> ? true : `${K} rows`
}
type Matrix = Assert<Matches[keyof Matches]>
type Lookup = Assert<Equal<Query.ResultRow<typeof lookup.plan>, { readonly mark: string; readonly id: number }>>
type LookupDialects = Assert<Equal<Query.DialectsOf<typeof lookup.plan>, Engine>>
type LookupInputs = Assert<Equal<Statement.InputOf<typeof lookup>, { readonly mark: string; readonly id: number }>>

// Exercise public call signatures as well as extraction helpers.
const mysql = My.Executor.make()
const postgres = Pg.Executor.make()
const sqlite = Sq.Executor.make()
postgres.execute(scenarios.modifyingCte.plan)
sqlite.execute(scenarios.insertReturning.plan)
mysql.execute(scenarios.nestedLock.plan)
mysql.execute(scenarios.intersectionAll.plan)
sqlite.execute(scenarios.intersection.plan)
sqlite.execute(scenarios.fullJoin.plan)
postgres.execute(scenarios.distinctOn.plan)
sqlite.execute(scenarios.disabledLock.plan)
mysql.execute(scenarios.enabledFilter.plan)
postgres.prepare(scenarios.correlatedCte.plan)
mysql.prepare(scenarios["matches.nestedCte"].plan)
Pg.Renderer.make().render(scenarios["excludes.alias"].plan)
Sq.Renderer.make().render(scenarios.cteBinds.plan)
My.Renderer.make().render(scenarios.conditionalLock.plan)
Pg.Renderer.make().render(scenarios.insertReturning.plan)
const prepared = postgres.prepare(Pg.Compiler.compile(lookup))
const rows = prepared.execute({ mark: "marker", id: 6 })
type PreparedRows = Assert<Equal<Effect.Success<typeof rows>[number], { readonly mark: string; readonly id: number }>>
// @ts-expect-error Named inputs are required even when used only inside a CTE
prepared.execute({ mark: "marker" })
// @ts-expect-error The id from the CTE is numeric
My.Compiler.compile(lookup).bind({ mark: "marker", id: "6" })

// @ts-expect-error MySQL does not support INSERT RETURNING
My.Renderer.make().render(scenarios.insertReturning.plan)
// @ts-expect-error MySQL cannot execute this mutation
mysql.execute(scenarios.insertReturning.plan)
// @ts-expect-error MySQL cannot run FULL JOIN
mysql.prepare(scenarios.fullJoin.plan)
// @ts-expect-error The PostgreSQL table function is still present inside EXISTS
mysql.prepare(scenarios.existsSeries.plan)
// @ts-expect-error The correlated table still requires LATERAL
Sq.Renderer.make().render(scenarios.existsLateral.plan)
// @ts-expect-error SQLite cannot evaluate a quantified comparison
sqlite.execute(scenarios.existsQuantified.plan)
// @ts-expect-error DISTINCT ON requires PostgreSQL
My.Compiler.compile(scenarios.distinctOn.plan)
// @ts-expect-error SQLite supports INTERSECT without ALL
sqlite.execute(scenarios.intersectionAll.plan)
// @ts-expect-error SQLite does not support row locks
Sq.Renderer.make().render(scenarios.rowLock.plan)
// @ts-expect-error Putting the lock inside EXISTS does not remove it
sqlite.execute(scenarios.nestedLock.plan)
// @ts-expect-error Prepared statements must reject a possible lock too
sqlite.prepare(scenarios.conditionalLock.plan)
// @ts-expect-error A scalar subquery must preserve the regular expression requirement
Sq.Compiler.compile(scenarios["matches.scalar"].plan)
// @ts-expect-error A second CTE cannot hide the regular expression from the prepared executor
sqlite.prepare(scenarios["excludes.nestedCte"].plan)
// @ts-expect-error RETURNING inside a writable CTE needs PostgreSQL
sqlite.execute(scenarios.modifyingCte.plan)
// @ts-expect-error Conditional predicates preserve the projected ID type
const invalidId: Rows<"disabledFilter"> = { id: "6" }
