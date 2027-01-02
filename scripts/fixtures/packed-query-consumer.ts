import { Query, Scalar } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import {
  analysis, description, duplicateKey, metadata, sequence, magnitudes, allIds, arrays, byTitle, docs, fromDocs, fromView, grouped, insertDoc, joined, maybeFirst, nestedPages, onlyFirst, pageSize,
  clearDocs, groupByDoc, mergeDocs, read, readIds, readWhere, returnId, rows, score, token, updateDoc, withExtra
} from "./dist/query.js"

const title: typeof description.resultSchema.Type = "page"
// @ts-expect-error The public declaration retains the column application type.
const invalidTitle: typeof description.resultSchema.Type = 2
const required: readonly Query.SqlFeature[] = metadata.requirements
const deterministic: boolean = analysis.deterministicOrdering
const magnitude: number = ({} as Query.ResultRow<typeof magnitudes>).magnitude
const numbers = Query.select({ n: sequence.n }).pipe(Query.from(sequence))
const third: Query.ResultRow<typeof numbers> = { n: 3 }
// @ts-expect-error recursive steps preserve the numeric column
const wrongNumber: Query.ResultRow<typeof numbers> = { n: "3" }
const id: number = ({} as Query.ResultRow<typeof readIds>).id
const body: string | null = ({} as Query.ResultRow<typeof joined>).body
const rank: Scalar.RuntimeOf<typeof score> = 0.5
const continued = read.pipe(Query.where(Query.eq(docs.id, 5)))
Pg.Renderer.make().render(continued)
Pg.Renderer.make().render(read.pipe(groupByDoc(true)))
Pg.Renderer.make().render(readWhere)
Pg.Renderer.make().render(insertDoc)
My.Renderer.make().render(updateDoc)
Pg.Executor.make().pipe(Pg.Executor.requireMutationFilter).execute(clearDocs)
const removed: Query.ResultRow<typeof clearDocs> = { id: 1 }
// @ts-expect-error the approved delete still returns numeric IDs
const wrongRemoved: Query.ResultRow<typeof clearDocs> = { id: "1" }
// @ts-expect-error approving a full-table operation cannot make it read-only
Pg.Executor.make().pipe(Pg.Executor.readOnly).execute(clearDocs)
// @ts-expect-error MySQL still cannot return rows from a delete
My.Executor.make().execute(clearDocs)
Pg.Executor.make().execute(mergeDocs)
// @ts-expect-error exporting a MERGE must preserve its dialect requirement
My.Executor.make().execute(mergeDocs)
token.column()
// @ts-expect-error a left join can produce a missing body
const invalid: string = ({} as Query.ResultRow<typeof joined>).body
// @ts-expect-error MySQL cannot return projected inserts
My.Renderer.make().render(insertDoc)
// @ts-expect-error exported id is still a number
const invalidId: Query.ResultRow<typeof readIds> = { id: "1" }

const first = Query.select({ id: docs.id }).pipe(fromDocs, onlyFirst, byTitle, pageSize)
const firstId: 1 = ({} as Query.ResultRow<typeof first>).id
// @ts-expect-error a reusable equality clause narrows the result to the literal 1
const wrongFirst: Query.ResultRow<typeof first> = { id: 2 }
const conditional = (enabled: boolean) => read.pipe(maybeFirst(enabled))
const second: Query.ResultRow<ReturnType<typeof conditional>> = { id: 2 }
Pg.Renderer.make().render(grouped)
const withJoin = first.pipe(withExtra(true))
const joinedFirst: 1 = ({} as Query.ResultRow<typeof withJoin>).id
// @ts-expect-error a reusable FROM cannot replace an existing source
read.pipe(fromDocs)
// @ts-expect-error the conditional join may already have supplied extra
withJoin.pipe(withExtra(true))
Pg.Renderer.make().render(read.pipe(withExtra(true)))
Pg.Renderer.make().render(Query.insert(docs).pipe(Query.from(rows), returnId))
Pg.Renderer.make().render(Query.insert(docs).pipe(Query.from(arrays), returnId))
// @ts-expect-error exported RETURNING can only modify a mutation
read.pipe(returnId)
My.Renderer.make().render(allIds)
Pg.Renderer.make().render(fromView)
const stored: Query.ResultRow<typeof fromView> = { amount: "2" }
// @ts-expect-error JSON paths project encoded strings through the view
const decoded: Query.ResultRow<typeof fromView> = { amount: 2 }
// @ts-expect-error PostgreSQL views retain their dialect across the declaration boundary
My.Renderer.make().render(fromView)
Pg.Renderer.make().render(nestedPages)
// @ts-expect-error nested functions retain their engine constraints
My.Renderer.make().render(nestedPages)

declare const failure: Pg.PostgresDriverError
const duplicate = duplicateKey(failure)
if (duplicate) {
  const code: "23505" = duplicate.code
  const tag: "@postgres/integrity-constraint-violation/unique-violation" = duplicate._tag
  const fields: readonly ["schemaName", "tableName", "constraintName", "detail"] = duplicate.primaryFields
}
