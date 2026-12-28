import { Query, Scalar } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import { docs, read, joined, readWhere, readIds, insertDoc, updateDoc, score, token } from "./dist/query.js"

const id: number = ({} as Query.ResultRow<typeof readIds>).id
const body: string | null = ({} as Query.ResultRow<typeof joined>).body
const rank: Scalar.RuntimeOf<typeof score> = 0.5
const continued = read.pipe(Query.where(Query.eq(docs.id, 5)))
Pg.Renderer.make().render(continued)
Pg.Renderer.make().render(readWhere)
Pg.Renderer.make().render(insertDoc)
My.Renderer.make().render(updateDoc)
token.column()
// @ts-expect-error a left join can produce a missing body
const invalid: string = ({} as Query.ResultRow<typeof joined>).body
// @ts-expect-error MySQL cannot return projected inserts
My.Renderer.make().render(insertDoc)
// @ts-expect-error exported id is still a number
const invalidId: Query.ResultRow<typeof readIds> = { id: "1" }
