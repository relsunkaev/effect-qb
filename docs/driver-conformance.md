# Test a database driver

Run `driverConformance` against the same configured executor that the application
will use. Supply a **disposable database** with permission to create and drop
tables. Each run creates a uniquely named table, writes two rows, deliberately
violates a primary key and drops the table. Run outside any ambient transaction.

```ts
import * as Pg from "effect-qb/postgres"
import { driverConformance } from "effect-qb/testing"

const checkDriver = <E, R>(driver: Pg.Executor.Driver<E, R>) =>
  driverConformance(Pg.Executor.make({ driver }), { affectedRows: true })
```

Run the returned Effect in your test runner, providing any services your driver
needs. Success lists the checks that ran. A failure has the tag
`DriverCheckError`, the failing `check` and its `cause`. A cause may contain SQL,
parameters or the driver's original error. Each check times out after ten
seconds by default. Pass `timeout` as an Effect duration to change that limit.

The suite checks direct and prepared execution, rebinding, SQL nulls, a leap
day, an integer beyond JavaScript's safe range, JSON encoding and decoding,
and normalized unique violations. It reads the entire stream, stops early and
interrupts an active consumer. A subsequent read checks that the driver is
still usable. A pool can hide an unreleased cursor, so supply `released` for a
direct check of the driver's own resources.

| Option | When to enable it |
| --- | --- |
| `affectedRows: true` | The driver reports affected rows for an insert. |
| `transaction` | Your executor can run a write inside a transaction. Pass the transaction wrapper that uses the same connection. The suite verifies the write inside the transaction, forces a failure and checks rollback. |
| `released` | You can observe the stream resources. Pass a boolean Effect such as `Effect.sync(() => openCursors.size === 0)`. |

## Try it on SQLite

SQLite clients that return ordinary JavaScript numbers can round large
integers before a codec sees them. Enable safe integers for the Effect SQL
client to preserve the exact value. With the same `driverConformance` import, run this in memory on Node.js.

```ts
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
```

The contract exercises the public query and decoding path. A buffered stream can
pass. Test native cursor size, backpressure and the driver's network protocol
separately when those guarantees matter.
