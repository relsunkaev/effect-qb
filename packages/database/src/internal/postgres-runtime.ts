import * as SqlClient from "effect/sql/SqlClient"
import * as PgClient from "@effect/sql-pg/PgClient"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import { parseQualifiedIdentifier, quote } from "./postgres-identifier.js"

export const providePostgresUrl = <A, E, R>(
  url: string,
  effect: Effect.Effect<A, E, R>
) =>
  Effect.provide(effect, PgClient.layer({
    url: Redacted.make(url)
  }))

export const runPostgresUrl = <A, E>(
  url: string,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
): Promise<A> =>
  Effect.runPromise(providePostgresUrl(url, effect))

/** Pin the ledger before migration SQL can change search_path.
 * An existing visible ledger may live after the first schema on that path. */
export const resolveMigrationTable = (name: string) =>
  Effect.gen(function*() {
    const parts = parseQualifiedIdentifier(name)
    if (!parts || parts.length !== 1) return name
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql.unsafe<{ schema: string | null }>(`
      select coalesce((
        select n.nspname from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where c.oid = pg_catalog.to_regclass($1)
      ), current_schema()) as schema
    `, [quote(parts[0])])
    return row?.schema ? `${quote(row.schema)}.${quote(parts[0])}` : name
  })

export const withReadOnlySnapshot = <A, E, R>(url: string, effect: Effect.Effect<A, E, R>) =>
  providePostgresUrl(url, Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql.withTransaction(Effect.gen(function*() {
      yield* sql.unsafe("set transaction isolation level repeatable read, read only")
      return yield* effect
    }))))
