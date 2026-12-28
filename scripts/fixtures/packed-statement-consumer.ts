import type * as Effect from "effect/Effect"
import { Query, type Statement, type Table } from "effect-qb"
import * as Sq from "effect-qb/sqlite"
import { all, bind, compiled, entries, find, logicalPlan, prepared, reader, staticPlan } from "./dist/statement.js"

declare const id: Table.SelectOf<typeof entries>["id"]
const input: Statement.InputOf<typeof find> = { id, fallback: { count: 42 } }
const bound = bind(input)
const read = prepared.execute({ fallback: { count: 7 }, id })
const row: Query.ResultRow<typeof bound.plan> = {
  id, payload: { count: 1 }, fallback: { count: 2 }, storedCount: "2"
}
const rows: Effect.Success<typeof read> = [row]
compiled.bind(input)
all.bind()
reader.execute(bound)
reader.execute(staticPlan)
const inspected: Statement.PlanOf<typeof find> = logicalPlan
Query.analyze(inspected)
// @ts-expect-error the public plan alias retains its unbound marker
reader.execute(inspected)
// @ts-expect-error a bare plan does not supply the named inputs
reader.execute(find.plan)
// @ts-expect-error bindings live on the artifact, even after the declaration round trip
reader.execute(bound.plan)
// @ts-expect-error the read-only policy survives declaration emit
reader.execute(Query.delete(entries))
// @ts-expect-error a query compiled without Statement.make has no named parameters
all.bind(input)
// @ts-expect-error a prepared read requires all named parameters
prepared.execute({ id })
// @ts-expect-error names must match even when the values have the expected types
prepared.execute({ key: id, fallback: { count: 7 } })
const extra = { ...input, key: id }
// @ts-expect-error extra named inputs on variables are rejected
prepared.execute(extra)
// @ts-expect-error extra named inputs on variables are rejected
compiled.bind(extra)
// @ts-expect-error the branded id survives declaration emit
compiled.bind({ id: 1, fallback: { count: 7 } })
// @ts-expect-error JSON parameters accept decoded application values
compiled.bind({ id, fallback: { count: "7" } })
// @ts-expect-error the result of traversing a JSON parameter is its stored value
const invalid: Effect.Success<typeof read> = [{ ...row, storedCount: 2 }]
// @ts-expect-error PostgreSQL statements cannot be used on SQLite
Sq.Executor.make().prepare(compiled)
void rows
