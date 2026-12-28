import * as Schema from "effect/Schema"
import { Column, Function, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

// Keep the oracle independent of the implementation's capability and codec tables.
// The same public plans run against source, packed declarations and real databases.
export const engines = ["postgres", "mysql", "sqlite"] as const
export type Engine = typeof engines[number]

const all = { postgres: true, mysql: true, sqlite: true } as const
const servers = { postgres: true, mysql: true, sqlite: false } as const
const exceptMysql = { postgres: true, mysql: false, sqlite: true } as const
const postgres = { postgres: true, mysql: false, sqlite: false } as const

const checks = Table.make("qb_checks", {
  id: Column.int().pipe(Column.primaryKey),
  label: Column.text().pipe(Column.nullable),
  data: Column.json(Schema.Struct({ quantity: Schema.NumberFromString })).pipe(Column.nullable)
})

export const create = "create table qb_checks (id int primary key, label text, data json)"
export const seed = `insert into qb_checks (id, label, data) values (1, null, null), (6, 'six', '{"quantity":"8"}')`

const related = Table.alias(checks, "related")
const ids = Query.select({ id: checks.id }).pipe(Query.from(checks))
const filter = Query.where(Query.gt(checks.id, 5))
const filtered = ids.pipe(filter)
const upperBound = ids.pipe(Query.where(Query.lt(checks.id, 10)))
const above = filtered.pipe(Query.with("above"))
const correlated = Query.select({ id: above.id }).pipe(
  Query.from(above),
  Query.where(Query.eq(above.id, checks.id))
)
const conditional = (enabled: boolean) => ids.pipe(Query.when(enabled, filter), Query.orderBy(checks.id))
const locked = filtered.pipe(Query.lock("update"))
export const conditionalLock = (enabled: boolean) => filtered.pipe(Query.when(enabled, Query.lock("update")))
const added = Query.insert(checks, { id: 9, label: "new?" }).pipe(
  Query.returning({ id: checks.id, label: checks.label })
)
const inserted = added.pipe(Query.with("added"))

// SELECT visits mark first. The CTE must bind the id first on every invocation.
export const lookup = Statement.make({ mark: Column.text(), id: checks.id }, ({ mark, id }) => {
  const item = ids.pipe(Query.where(Query.eq(checks.id, id)), Query.with("item"))
  return Query.select({ mark, id: item.id }).pipe(Query.from(item))
})

const selectIds = 'select "qb_checks"."id" as "id" from "qb_checks"'
const ordered = 'order by "qb_checks"."id" asc'
const aboveFive = `${selectIds} where ("qb_checks"."id" > ?)`
const belowTen = `${selectIds} where ("qb_checks"."id" < ?)`
const withAbove = `with "above" as (${aboveFive})`
const insert = 'insert into "qb_checks" ("id", "label") values (?, ?) returning "qb_checks"."id" as "id", "qb_checks"."label" as "label"'
const allRows = [{ id: 1 }, { id: 6 }] as const
const selected = [{ id: 6 }] as const

export const scenarios = {
  nestedCodec: {
    plan: Query.select({ id: checks.id, info: { label: checks.label, data: checks.data } }).pipe(
      Query.from(checks),
      Query.orderBy(checks.id)
    ),
    supported: all,
    requirements: [],
    sql: (engine: Engine) => {
      const data = engine === "sqlite" ? 'cast("qb_checks"."data" as text)' : '"qb_checks"."data"'
      return `select "qb_checks"."id" as "id", "qb_checks"."label" as "info__label", ${data} as "info__data" from "qb_checks" ${ordered}`
    },
    params: [],
    rows: [
      { id: 1, info: { label: null, data: null } },
      { id: 6, info: { label: "six", data: { quantity: 8 } } }
    ]
  },
  optionalAlias: {
    plan: Query.select({ id: checks.id, otherId: related.id }).pipe(
      Query.from(checks),
      Query.leftJoin(related, Query.eq(checks.label, related.label)),
      Query.orderBy(checks.id)
    ),
    supported: all,
    requirements: [],
    sql: `select "qb_checks"."id" as "id", "related"."id" as "otherId" from "qb_checks" left join "qb_checks" as "related" on ("qb_checks"."label" = "related"."label") ${ordered}`,
    params: [],
    rows: [{ id: 1, otherId: null }, { id: 6, otherId: 6 }]
  },
  fullJoin: {
    plan: Query.select({ id: checks.id, otherId: related.id }).pipe(
      Query.from(checks),
      Query.fullJoin(related, Query.eq(checks.label, related.label)),
      Query.orderBy(Function.coalesce(checks.id, 88))
    ),
    supported: exceptMysql,
    requirements: ["fullJoin"],
    sql: 'select "qb_checks"."id" as "id", "related"."id" as "otherId" from "qb_checks" full join "qb_checks" as "related" on ("qb_checks"."label" = "related"."label") order by coalesce("qb_checks"."id", ?) asc',
    params: [88],
    rows: [{ id: 1, otherId: null }, { id: 6, otherId: 6 }, { id: null, otherId: 1 }]
  },
  intersection: {
    plan: Query.intersect(filtered, upperBound),
    supported: all,
    requirements: ["setIntersection"],
    sql: (engine: Engine) => engine === "sqlite"
      ? `${aboveFive} intersect ${belowTen}`
      : `(${aboveFive}) intersect (${belowTen})`,
    params: [5, 10],
    rows: selected
  },
  intersectionAll: {
    plan: Query.intersectAll(filtered, upperBound),
    supported: servers,
    requirements: ["setAll"],
    sql: `(${aboveFive}) intersect all (${belowTen})`,
    params: [5, 10],
    rows: selected
  },
  distinctOn: {
    plan: filtered.pipe(Pg.Query.distinctOn(checks.id), Query.orderBy(checks.id)),
    supported: postgres,
    requirements: ["distinctOn"],
    sql: `select distinct on ("qb_checks"."id") "qb_checks"."id" as "id" from "qb_checks" where ("qb_checks"."id" > ?) ${ordered}`,
    params: [5],
    rows: selected
  },
  enabledFilter: {
    plan: conditional(true),
    supported: all,
    requirements: [],
    sql: `${aboveFive} ${ordered}`,
    params: [5],
    rows: selected
  },
  disabledFilter: {
    plan: conditional(false),
    supported: all,
    requirements: [],
    sql: `${selectIds} ${ordered}`,
    params: [],
    rows: allRows
  },
  cteBinds: {
    plan: Query.select({ mark: Query.literal("42"), id: above.id }).pipe(Query.from(above)),
    supported: all,
    requirements: [],
    sql: `${withAbove} select ? as "mark", "above"."id" as "id" from "above"`,
    params: [5, "42"],
    rows: [{ mark: "42", id: 6 }]
  },
  correlatedCte: {
    plan: ids.pipe(Query.where(Query.gt(checks.id, 1)), Query.where(Query.exists(correlated))),
    supported: all,
    requirements: [],
    sql: `${selectIds} where ("qb_checks"."id" > ?) and exists (${withAbove} select "above"."id" as "id" from "above" where ("above"."id" = "qb_checks"."id"))`,
    params: [1, 5],
    rows: selected
  },
  rowLock: {
    plan: locked,
    supported: servers,
    requirements: ["rowLocking"],
    sql: `${aboveFive} for update`,
    params: [5],
    rows: selected
  },
  nestedLock: {
    plan: ids.pipe(Query.where(Query.exists(locked)), Query.orderBy(checks.id)),
    supported: servers,
    requirements: ["rowLocking"],
    sql: `${selectIds} where exists (${aboveFive} for update) ${ordered}`,
    params: [5],
    rows: allRows
  },
  conditionalLock: {
    plan: conditionalLock(true),
    supported: servers,
    requirements: ["rowLocking"],
    sql: `${aboveFive} for update`,
    params: [5],
    rows: selected
  },
  disabledLock: {
    plan: filtered.pipe(Query.when(false, Query.lock("update"))),
    supported: all,
    requirements: [],
    sql: aboveFive,
    params: [5],
    rows: selected
  },
  insertReturning: {
    plan: added,
    supported: exceptMysql,
    requirements: ["returning"],
    sql: insert,
    params: [9, "new?"],
    rows: [{ id: 9, label: "new?" }]
  },
  modifyingCte: {
    plan: Query.select({ id: inserted.id }).pipe(Query.from(inserted)),
    supported: postgres,
    requirements: ["modifyingCte", "returning"],
    sql: `with "added" as (${insert}) select "added"."id" as "id" from "added"`,
    params: [9, "new?"],
    rows: [{ id: 9 }]
  }
} as const

export type Scenario = typeof scenarios[keyof typeof scenarios]
export type Supported<D extends Engine> = Extract<Scenario, { supported: Record<D, true> }>

export const isSupported = <D extends Engine>(scenario: Scenario, engine: D): scenario is Supported<D> =>
  scenario.supported[engine]

export const expectedSql = (scenario: Scenario, engine: Engine): string => {
  const sql = typeof scenario.sql === "string" ? scenario.sql : scenario.sql(engine)
  if (engine === "mysql") return sql.replaceAll('"', "`")
  let index = 0
  return engine === "postgres" ? sql.replaceAll("?", () => `$${++index}`) : sql
}
