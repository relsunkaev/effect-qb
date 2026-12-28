# Database errors

Use `effect-qb/errors` when the same application decision applies across
databases. The predicates narrow the original executor error, including its
dialect fields and any query metadata. Importing the predicates does not load
the database error catalogs.

```ts
import * as Effect from "effect/Effect"
import { Column, Query, Table } from "effect-qb"
import * as Errors from "effect-qb/errors"
import * as Pg from "effect-qb/postgres"

const users = Table.make("users", {
  email: Column.text().pipe(Column.primaryKey)
})

const register = (email: string) =>
  Pg.Executor.make().execute(Query.insert(users, { email })).pipe(
    Effect.as({ created: true } as const),
    Effect.catchIf(Errors.isUniqueViolation, (error) =>
      Effect.succeed({ created: false, constraint: error.constraintName } as const))
  )
```

These guards accept unknown input and recognize normalized driver errors.
For a raw driver failure, first use the matching dialect's normalizer such as
`Pg.Errors.normalizePostgresDriverError`. An application error with a matching
code, a copied error object or text from a database log will not match.

| Predicate | PostgreSQL | MySQL | SQLite |
| --- | --- | --- | --- |
| `isUniqueViolation` | Unique violation | Duplicate key or unique constraint | Unique, primary key or rowid |
| `isForeignKeyViolation` | Foreign key violation | Missing parent or dependent child | Foreign key |
| `isSerializationFailure` | Serialization failure | — | — |
| `isDeadlock` | Deadlock detected | Transaction deadlock | — |
| `isLockContention` | Lock unavailable | Lock wait timeout or NOWAIT | Busy or locked, including snapshot conflicts |
| `isTransactionConflict` | Serialization, deadlock or lock contention | Deadlock or lock contention | Lock contention |
| `isConnectionFailure` | Connection, availability or transport failure | Connection or transport failure | Database open failure |

A generic constraint failure gives too little information to identify a
duplicate or foreign key violation. SQLite's extended code can supply that
detail when it agrees with the primary code. If a MySQL or SQLite driver
reports a symbol and a contradictory numeric code, the dialect's catalog
lookup keeps the symbol. The semantic predicates decline to classify the
error.

MySQL reports a transaction deadlock with SQLSTATE `40001`. Its specific deadlock code
determines the classification. The SQLSTATE alone is insufficient.

## Include transaction boundaries

A constraint can fail during commit even when every statement succeeds. Wrap
the entire program with `withNormalizedTransaction` to handle those failures in
the same place as statement failures.

```ts
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Errors from "effect-qb/errors"
import * as Pg from "effect-qb/postgres"

const publish = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.unsafe("update batches set published = true where ready")
}).pipe(
  Pg.Executor.withNormalizedTransaction({ isolationLevel: "serializable" }),
  Effect.as("published" as const),
  Effect.catchIf(Errors.isSerializationFailure, () => Effect.succeed("conflict" as const))
)
```

Without an isolation change, use `program.pipe(Pg.Executor.withNormalizedTransaction)`.
The MySQL and SQLite executors expose the same no-options form. PostgreSQL
isolation applies to the outer transaction. Nested calls without options use
the ambient client's savepoints.

The wrapper delegates to Effect's SQL client and converts `SqlError` from
acquisition, begin, isolation setup, statements, savepoints, commit and rollback
into the selected dialect's driver errors. Application errors, existing executor
errors, defects from the body and interruption keep their original channels.
Existing `withTransaction` calls keep their behavior.

If a rollback or commit cleanup also fails, Effect may report several failures
as defects. The opt-in wrapper restores the body failure and exposes the SQL
failures together. Use `Effect.exit` and inspect every `exit.cause.reasons`
entry on failure when cleanup matters. A single-error handler can miss the
second failure. The predicates and wrappers never retry. A lost connection
during commit can leave the outcome of a write unknown.
