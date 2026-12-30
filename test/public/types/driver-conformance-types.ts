import * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { type Check, DriverCheckError, driverConformance } from "effect-qb/testing"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

interface Connection { readonly connection: unique symbol }
interface Registry { readonly registry: unique symbol }
declare const driver: Sq.Executor.Driver<Error, Connection>
declare const released: Effect.Effect<boolean, Error, Registry>
const db = Sq.Executor.make({ driver })
const suite = driverConformance(db, { released })
type Context = Expect<Equal<Effect.Services<typeof suite>, Connection | Registry>>
type Failure = Expect<Equal<Effect.Error<typeof suite>, DriverCheckError>>
type Passed = Expect<Equal<Effect.Success<typeof suite>, readonly Check[]>>

const standard = driverConformance(Pg.Executor.make(), {
  affectedRows: true, transaction: Pg.Executor.withNormalizedTransaction
})
type Standard = Expect<Equal<Effect.Services<typeof standard>, SqlClient.SqlClient>>
const local = driverConformance(Sq.Executor.make({ driver: Sq.Executor.driver(() => Effect.succeed([])) }))
type Local = Expect<Equal<Effect.Services<typeof local>, never>>

// @ts-expect-error the contract creates and populates a test table
driverConformance(db.pipe(Sq.Executor.readOnly))
// @ts-expect-error supply a configured executor, not the driver without codecs
driverConformance(driver)
// @ts-expect-error release probes must return a Boolean
driverConformance(db, { released: Effect.succeed(1) })
