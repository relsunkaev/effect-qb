import type * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import * as Copy from "effect-qb/postgres/copy"
import { type Check, type DriverCheckError } from "effect-qb/testing"
import { addresses, contract, find, load, report } from "./dist/ecosystem.js"

const tag: "many" = addresses.kind
const code: "opaque-sql" | undefined = report[0]?.code
const test: Effect.Effect<readonly Check[], DriverCheckError, SqlClient.SqlClient> = contract
Pg.Renderer.make().render(find)
// @ts-expect-error the relationship's citext predicate requires PostgreSQL
Sq.Renderer.make().render(find)
const sample = { owner: 1, address: "Ada@Example.org" }
const count: Effect.Effect<number, Copy.CopyError> = Stream.make(sample).pipe(load)
// @ts-expect-error one row adds an unknown column
Stream.make(sample, { ...sample, typo: 1 }).pipe(load)
