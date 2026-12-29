import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"
import * as Stream from "effect/Stream"
import { isBoundQuery } from "../compiler.js"
import type { Driver, DriverResult } from "../executor.js"
import type { RenderedQuery } from "../renderer.js"
import type { FlatRow } from "../row-decoder.js"
import { inProducerStatement, postgresTransactionStream } from "./postgres-stream.js"

// MySQL rejects transaction control over the binary prepared-statement protocol.
// These compiler-generated statements have no values to interpolate.
const transactionControl = (query: RenderedQuery<unknown>) =>
  query.dialect === "mysql" && query.params.length === 0 && isBoundQuery(query) &&
  query.analysis.capabilities.includes("transaction")

const execute = (query: RenderedQuery<unknown>) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => {
    const statement = sql.unsafe<FlatRow>(query.sql, [...query.params])
    if (query.dialect === "postgres") return inProducerStatement(statement)
    return transactionControl(query) ? statement.unprepared : statement
  })

export const streamFromSqlClient = <Dialect extends string>(
  query: RenderedQuery<unknown, Dialect>
): Stream.Stream<FlatRow, SqlError.SqlError, SqlClient.SqlClient> => {
  // Both Effect SQLite clients buffer their results and have no native cursor.
  if (query.dialect === "sqlite") return Stream.fromIterableEffect(execute(query))
  return Stream.unwrap(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const transaction = yield* Effect.serviceOption(sql.transactionService)
    const connection = Option.isSome(transaction) ? transaction.value[0] : yield* sql.reserve
    if (query.dialect === "postgres" && Option.isSome(transaction) && isBoundQuery(query) &&
      (query.analysis.statement === "select" || query.analysis.statement === "set") &&
      !query.analysis.capabilities.includes("write") && typeof connection.executeUnprepared === "function") {
      return postgresTransactionStream(connection, query)
    }
    return connection.executeStream(query.sql, [...query.params], undefined)
  }))
}

/** Each client shares the transport. Only the shape of mutation metadata varies. */
export const sqlClientDriver = <Dialect extends string>(
  dialect: Dialect,
  toResult?: (raw: unknown) => DriverResult
): Driver<Dialect, SqlError.SqlError, SqlClient.SqlClient> => ({
  dialect,
  execute,
  stream: streamFromSqlClient,
  ...(toResult && {
    executeResult: (query: RenderedQuery<unknown, Dialect>) =>
      transactionControl(query)
        ? Effect.map(execute(query), toResult)
        : Effect.flatMap(SqlClient.SqlClient, (sql) => {
          const raw = sql.unsafe<FlatRow>(query.sql, [...query.params]).raw
          return Effect.map(query.dialect === "postgres" ? inProducerStatement(raw) : raw, toResult)
        })
  })
})
