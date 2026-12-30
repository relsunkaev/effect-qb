import type { Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { places, search } from "./dist/extensions.js"

const plan = search("coffee")
Pg.Renderer.make().render(plan)
// @ts-expect-error The emitted query still requires PostgreSQL.
Sq.Renderer.make().render(plan)

declare const row: Query.ResultRow<typeof plan>
const embedding: readonly number[] = row.embedding
const score: number = row.score
const distance: number = row.distance
const label: string | null = row.label
// @ts-expect-error A missing hstore key is SQL NULL.
const required: string = row.label
// @ts-expect-error The table expects numeric components rather than serialized text.
const bad: Table.InsertOf<typeof places>["embedding"] = "[1,2,3]"
