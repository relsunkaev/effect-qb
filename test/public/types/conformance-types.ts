import { Query } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { conditionalLock, lookup, scenarios, type Engine, type Scenario } from "../conformance/scenarios.js"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
type ExpectedDialects<S extends Scenario> = {
  [D in Engine]: S["supported"][D] extends true ? D : never
}[Engine]
type Cases = typeof scenarios
type Rows<K extends keyof Cases> = Query.ResultRow<Cases[K]["plan"]>
type Matches = {
  [K in keyof Cases]:
    Equal<Query.DialectsOf<Cases[K]["plan"]>, ExpectedDialects<Cases[K]>> extends false ? `${K} dialects` :
    Equal<Query.RequirementsOf<Cases[K]["plan"]>, Cases[K]["requirements"][number]> extends false ? `${K} requirements` :
    Cases[K]["rows"] extends readonly [] ? true :
    Equal<keyof Cases[K]["rows"][number], keyof Rows<K>> extends false ? `${K} columns` :
    Cases[K]["rows"][number] extends Rows<K> ? true : `${K} rows`
}
type Matrix = Assert<Matches[keyof Matches]>
type OptionalJoin = Assert<Equal<Rows<"optionalAlias">["otherId"], number | null>>
type FullJoin = Assert<Equal<Rows<"fullJoin">["id"], number | null>>
type Codec = Assert<Equal<NonNullable<Rows<"nestedCodec">["info"]["data"]>["quantity"], number>>
type Dynamic = Assert<Equal<Rows<"enabledFilter">["id"], number>>
type ConditionalLock = Assert<Equal<Query.ResultRow<ReturnType<typeof conditionalLock>>["id"], number>>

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
Sq.Renderer.make().render(scenarios.cteBinds.plan)
My.Renderer.make().render(scenarios.conditionalLock.plan)
Pg.Renderer.make().render(scenarios.insertReturning.plan)
const prepared = postgres.prepare(Pg.Compiler.compile(lookup))
prepared.execute({ mark: "marker", id: 6 })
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
// @ts-expect-error RETURNING inside a writable CTE needs PostgreSQL
sqlite.execute(scenarios.modifyingCte.plan)
// @ts-expect-error Conditional predicates preserve the projected ID type
const invalidId: Rows<"disabledFilter"> = { id: "6" }
