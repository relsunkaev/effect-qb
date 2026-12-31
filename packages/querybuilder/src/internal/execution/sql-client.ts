import * as Context from "effect/Context"
import * as Layer from "effect/Layer"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as SqlClient from "effect/sql/SqlClient"
import type * as SqlError from "effect/sql/SqlError"
import * as Stream from "effect/Stream"
import { isBoundQuery } from "../compiler.js"
import type { StreamDriver } from "./driver.js"
import type { DriverResult } from "../executor.js"
import type { RenderedQuery } from "../renderer.js"
import type { FlatRow } from "../row-decoder.js"

type PostgresTransport = typeof import("./postgres-stream.js").postgresTransport

// MySQL rejects transaction control over the binary prepared-statement protocol.
// These compiler-generated statements have no values to interpolate.
const transactionControl = (query: RenderedQuery<unknown>) =>
  query.dialect === "mysql" && query.params.length === 0 && isBoundQuery(query) &&
  query.analysis.capabilities.includes("transaction")

const execute = (query: RenderedQuery<unknown>, postgres: PostgresTransport | undefined) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => {
    const statement = sql.unsafe<FlatRow>(query.sql, [...query.params])
    if (postgres && query.dialect === "postgres") return postgres.statement(statement)
    return transactionControl(query) ? statement.unprepared : statement
  })

export const streamRows = <Dialect extends string>(
  query: RenderedQuery<unknown, Dialect>, postgres: PostgresTransport | undefined
): Stream.Stream<FlatRow, SqlError.SqlError, SqlClient.SqlClient> => {
  // Both Effect SQLite clients buffer their results and have no native cursor.
  if (query.dialect === "sqlite") return Stream.fromIterableEffect(execute(query, postgres))
  return Stream.unwrap(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const transaction = yield* Effect.serviceOption(sql.transactionService)
    const connection = Option.isSome(transaction) ? transaction.value[0] : yield* sql.reserve
    if (postgres && query.dialect === "postgres" && Option.isSome(transaction) && isBoundQuery(query) &&
      (query.analysis.statement === "select" || query.analysis.statement === "set") &&
      !query.analysis.capabilities.includes("write") && typeof connection.executeUnprepared === "function") {
      return postgres.stream(connection, query)
    }
    return connection.executeStream(query.sql, [...query.params], undefined)
  }))
}

/** Each client shares the transport. Only the shape of mutation metadata varies. */
export const sqlClientDriver = <Dialect extends string>(
  dialect: Dialect,
  toResult?: (raw: unknown) => DriverResult,
  postgres?: PostgresTransport
): StreamDriver<Dialect, SqlError.SqlError, SqlClient.SqlClient> => ({
  dialect,
  streaming: dialect === "sqlite" ? "buffered" : "driver",
  execute: query => execute(query, postgres),
  stream: query => streamRows(query, postgres),
  ...(toResult && {
    executeResult: (query: RenderedQuery<unknown, Dialect>) => {
      const kind = isBoundQuery(query) ? query.analysis.statement : undefined
      if (kind !== "insert" && kind !== "update" && kind !== "delete" && kind !== "merge") {
        return Effect.map(execute(query, postgres), rows => ({ rows }))
      }
      return Effect.flatMap(SqlClient.SqlClient, (sql) => {
        const raw = sql.unsafe<FlatRow>(query.sql, [...query.params]).raw
        return Effect.map(postgres && query.dialect === "postgres" ? postgres.statement(raw) : raw, value => {
          const result = toResult(value)
          // MySQL supplies a sentinel insertId on non-insert headers.
          if (kind === "insert" || result.insertId === undefined) return result
          const { insertId, ...rest } = result
          return rest
        })
      })
    }
  })
})

/** A client validated once when its layer is built. Client identity and
 * compiler dialect both matter when promising incremental delivery. */
export interface DialectClient<D extends string> {
  readonly "effect-qb/Client": D
}

export interface ClientMismatch<D extends string> {
  readonly _tag: "ClientMismatch"
  readonly expected: D
  readonly driver: string
}

export interface ClientLayer<D extends string>
  extends Layer.Layer<DialectClient<D>, ClientMismatch<D>, SqlClient.SqlClient> {}

export const dialectClient = <D extends "postgres" | "mysql" | "sqlite">(dialect: D, postgres?: PostgresTransport) => {
  const Client = Context.Service<DialectClient<D>, SqlClient.SqlClient>(`effect-qb/${dialect}/Client`)
  const layer = Layer.effect(Client, Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const actual = sql.onDialectOrElse({
      pg: () => "postgres", mysql: () => "mysql", sqlite: () => "sqlite", orElse: () => undefined
    })
    if (actual !== dialect || (dialect === "postgres" && sql.driver !== "pg") ||
      (dialect === "mysql" && sql.driver !== "mysql2")) {
      return yield* Effect.fail({ _tag: "ClientMismatch", expected: dialect, driver: sql.driver } satisfies ClientMismatch<D>)
    }
    return sql
  }))
  const driver = (toResult?: (raw: unknown) => DriverResult): StreamDriver<D, SqlError.SqlError, DialectClient<D>> => {
    const source = sqlClientDriver(dialect, toResult, postgres)
    const provide = <A>(effect: Effect.Effect<A, SqlError.SqlError, SqlClient.SqlClient>) =>
      Effect.flatMap(Client, sql => Effect.provideService(effect, SqlClient.SqlClient, sql))
    return {
      dialect,
      streaming: dialect === "sqlite" ? "buffered" : "incremental",
      execute: query => provide(source.execute(query)),
      stream: query => Stream.unwrap(Effect.map(Client, sql =>
        Stream.provideService(source.stream(query), SqlClient.SqlClient, sql))),
      ...(source.executeResult && { executeResult: (query: RenderedQuery<unknown, D>) =>
        provide(source.executeResult!(query)) })
    }
  }
  return { layer, driver }
}
