// Generated from docs/driver-conformance.md.
import * as Pg from "effect-qb/postgres"
import { driverConformance } from "effect-qb/testing"

const checkDriver = <E, R>(driver: Pg.Executor.Driver<E, R>) =>
  driverConformance(Pg.Executor.make({ driver }), { affectedRows: true })

import { SqliteClient } from "@effect/sql-sqlite-node"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Sq from "effect-qb/sqlite"

const checks = await Effect.runPromise(driverConformance(Sq.Executor.make(), {
  transaction: Sq.Executor.withNormalizedTransaction
}).pipe(
  Effect.provideService(SqlClient.SafeIntegers, true),
  Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
))

export {}
