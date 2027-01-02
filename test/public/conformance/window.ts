import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"

const items = Table.make("items", { id: Column.int() })
const count = Query.count(items.id)

export const windowScenarios = {
  windowGroups: {
    plan: Query.select({
      n: Pg.Function.over(count, { orderBy: [{ value: items.id }], frame: { unit: "groups", start: "currentRow" } })
    }).pipe(Query.from(items)),
    supported: { postgres: true, mysql: false, sqlite: true },
    sql: 'select count("items"."id") over (order by "items"."id" asc groups current row) as "n" from "items"'
  },
  sqliteWindowFrame: {
    plan: Query.select({
      n: Sqlite.Function.over(count, { frame: { unit: "groups", start: "currentRow" } })
    }).pipe(Query.from(items)),
    supported: { postgres: false, mysql: false, sqlite: true },
    sql: 'select count("items"."id") over (groups current row) as "n" from "items"'
  }
} as const
