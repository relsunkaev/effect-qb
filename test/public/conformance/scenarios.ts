import * as Schema from "effect/Schema"
import { Aggregate, Column, Function, Query, Statement, Table } from "effect-qb"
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
const series = Pg.Query.generateSeries(1, 6, 5, "steps")
const lateral = Query.select({ id: related.id }).pipe(
  Query.from(related),
  Query.where(Query.eq(related.label, checks.label)),
  Query.lateral("same_label")
)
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
const driverFlag = (engine: Engine, value: boolean) => engine === "postgres" ? value : Number(value)

// Use opposite predicates over nullable input. Only one matches a row, so the
// scalar wrapper must handle an empty result and EXISTS must return both values.
const matches = Query.regexMatch(checks.label, "^s")
const excludes = Query.regexNotMatch(checks.label, "^s")
const compose = (predicate: typeof matches | typeof excludes, positive: boolean) => {
  const condition = Query.where(predicate)
  const matching = ids.pipe(condition)
  const derived = matching.pipe(Query.as("derived"))
  const cte = matching.pipe(Query.with("picked"))
  const viaCte = Query.select({ id: cte.id }).pipe(Query.from(cte))
  const nested = viaCte.pipe(Query.with("wrapped"))

  const expression = (engine: Engine) => {
    const operator = engine === "postgres" ? (positive ? "~" : "!~") : (positive ? "regexp" : "not regexp")
    return `("qb_checks"."label" ${operator} ?)`
  }
  const projected = (key: string) => (engine: Engine) =>
    `select ${expression(engine)} as "${key}" from "qb_checks" ${ordered}`
  const where = (engine: Engine) => `${selectIds} where ${expression(engine)}`
  const prefix = (engine: Engine) => `with "picked" as (${where(engine)})`
  const fromCte = 'select "picked"."id" as "id" from "picked"'
  const flags = [{ ok: null }, { ok: positive }] as const
  const rawFlags = (key: string) => (engine: Engine) => [{ [key]: null }, { [key]: driverFlag(engine, positive) }]
  const rows = positive ? selected : [] as const
  const scenario = <Plan, const Rows extends readonly unknown[]>(
    plan: Plan, sql: (engine: Engine) => string, rows: Rows,
    options: {
      readonly raw?: (engine: Engine) => readonly Record<string, unknown>[]
      readonly params?: readonly unknown[]
    } = {}
  ) => ({ plan, sql, rows, raw: options.raw, params: options.params ?? ["^s"], supported: servers, requirements: ["regex"] } as const)

  return {
    direct: scenario(
      Query.select({ ok: predicate }).pipe(Query.from(checks), Query.orderBy(checks.id)),
      projected("ok"), flags, { raw: rawFlags("ok") }
    ),
    alias: scenario(
      Query.select({ ok: Query.as(predicate, "accepted") }).pipe(Query.from(checks), Query.orderBy(checks.id)),
      projected("accepted"), flags, { raw: rawFlags("accepted") }
    ),
    derived: scenario(
      Query.select({ id: derived.id }).pipe(Query.from(derived)),
      engine => `select "derived"."id" as "id" from (${where(engine)}) as "derived"`, rows
    ),
    cte: scenario(viaCte, engine => `${prefix(engine)} ${fromCte}`, rows),
    nestedCte: scenario(
      Query.select({ id: nested.id }).pipe(Query.from(nested)),
      engine => `${prefix(engine)}, "wrapped" as (${fromCte}) select "wrapped"."id" as "id" from "wrapped"`, rows
    ),
    exists: scenario(
      Query.select({ ok: Query.exists(matching) }),
      engine => `select exists (${where(engine)}) as "ok"`, [{ ok: positive }],
      { raw: engine => [{ ok: driverFlag(engine, positive) }] }
    ),
    scalar: scenario(
      Query.select({ id: Query.scalar(matching) }),
      engine => `select (${where(engine)}) as "id"`, [{ id: positive ? 6 : null }]
    ),
    union: scenario(
      Query.union(matching, ids.pipe(Query.where(Query.gt(checks.id, 20)))),
      engine => `(${where(engine)}) union (${selectIds} where ("qb_checks"."id" > ?))`, rows, { params: ["^s", 20] }
    ),
    conditional: scenario(ids.pipe(Query.when(true, condition)), where, rows)
  } as const
}

type Contexts = ReturnType<typeof compose>
const named = <const Name extends string>(name: Name, cases: Contexts) =>
  Object.fromEntries(Object.entries(cases).map(([key, value]) => [`${name}.${key}`, value])) as {
    readonly [K in keyof Contexts as `${Name}.${K}`]: Contexts[K]
  }

const direct = {
  nonPostgresGrouping: {
    plan: ids.pipe(Query.groupBy(checks.id, checks.data), Query.orderBy(checks.id)),
    supported: { postgres: false, mysql: true, sqlite: true },
    requirements: ["nonPostgresGrouping"],
    sql: selectIds + ' group by "qb_checks"."id", "qb_checks"."data" order by "qb_checks"."id" asc',
    params: [],
    rows: [{ id: 1 }, { id: 6 }]
  },
  nonPostgresOrdering: {
    plan: ids.pipe(Query.orderBy(checks.data)),
    supported: { postgres: false, mysql: true, sqlite: true },
    requirements: ["nonPostgresOrdering"],
    sql: selectIds + ' order by "qb_checks"."data" asc',
    params: [],
    rows: [{ id: 1 }, { id: 6 }]
  },
  aggregateFilter: {
    plan: Query.select({
      id: Query.max(checks.id).pipe(Aggregate.filter(Query.lt(checks.id, 5)))
    }).pipe(Query.from(checks)),
    supported: exceptMysql,
    requirements: ["aggregateFilter"],
    sql: 'select max("qb_checks"."id") filter (where ("qb_checks"."id" < ?)) as "id" from "qb_checks"',
    params: [5],
    rows: [{ id: 1 }]
  },
  aggregateOrder: {
    plan: Query.select({
      id: Query.min(checks.id).pipe(Aggregate.distinct, Aggregate.orderBy(checks.id, "desc"))
    }).pipe(Query.from(checks)),
    supported: exceptMysql,
    requirements: ["aggregateOrder"],
    sql: 'select min(distinct "qb_checks"."id" order by "qb_checks"."id" desc) as "id" from "qb_checks"',
    params: [],
    rows: [{ id: 1 }]
  },
  orderedSet: {
    plan: Query.select({ median: Pg.Function.percentileCont(0.5, checks.id) }).pipe(Query.from(checks)),
    supported: postgres,
    requirements: ["orderedSet"],
    sql: 'select percentile_cont(cast(? as float8)) within group (order by "qb_checks"."id" asc) as "median" from "qb_checks"',
    params: [0.5],
    rows: [{ median: 3.5 }]
  },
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
    raw: (engine: Engine) => [
      { id: 1, info__label: null, info__data: null },
      { id: 6, info__label: "six", info__data: engine === "sqlite" ? '{"quantity":"8"}' : { quantity: "8" } }
    ],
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
  rightJoin: {
    plan: Query.select({ id: checks.id, otherId: related.id }).pipe(
      Query.from(checks),
      Query.rightJoin(related, Query.eq(checks.label, related.label)),
      Query.orderBy(related.id)
    ),
    supported: all,
    requirements: ["rightJoin"],
    sql: 'select "qb_checks"."id" as "id", "related"."id" as "otherId" from "qb_checks" right join "qb_checks" as "related" on ("qb_checks"."label" = "related"."label") order by "related"."id" asc',
    params: [],
    rows: [{ id: null, otherId: 1 }, { id: 6, otherId: 6 }]
  },
  quantifiedComparison: {
    plan: ids.pipe(Query.where(Query.compareAny(checks.id, filtered, "eq"))),
    supported: servers,
    requirements: ["quantifiedComparison"],
    sql: `${selectIds} where ("qb_checks"."id" = any (${aboveFive}))`,
    params: [5],
    rows: selected
  },
  lateral: {
    plan: ids.pipe(Query.innerJoin(lateral, Query.eq(lateral.id, checks.id))),
    supported: servers,
    requirements: ["lateral"],
    sql: `${selectIds} inner join lateral (select "related"."id" as "id" from "qb_checks" as "related" where ("related"."label" = "qb_checks"."label")) as "same_label" on ("same_label"."id" = "qb_checks"."id")`,
    params: [],
    rows: selected
  },
  generateSeries: {
    plan: Query.select({ id: series.value }).pipe(Query.from(series), Query.orderBy(series.value)),
    supported: postgres,
    requirements: ["generateSeries"],
    sql: 'select "steps"."value" as "id" from generate_series(cast(? as numeric), cast(? as numeric), cast(? as numeric)) as "steps"("value") order by "steps"."value" asc',
    params: [1, 6, 5],
    raw: () => [{ id: "1" }, { id: "6" }],
    rows: allRows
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
  distinctLock: {
    plan: filtered.pipe(Query.distinct(), Query.lock("update")),
    supported: { postgres: false, mysql: true, sqlite: false },
    requirements: ["rowLocking", "extendedRowLocking"],
    sql: `select distinct "qb_checks"."id" as "id" from "qb_checks" where ("qb_checks"."id" > ?) for update`,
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

type ExpectedSql = { readonly sql: string | ((engine: Engine) => string) }
const sqlFor = (scenario: ExpectedSql, engine: Engine) =>
  typeof scenario.sql === "string" ? scenario.sql : scenario.sql(engine)

// Wrapping the read must preserve its feature restrictions even though the
// outer SELECT has no FROM. Keep concrete plans at their public call sites.
const exists = <Plan, Support, Requirements>(
  source: ExpectedSql & { readonly supported: Support; readonly requirements: Requirements; readonly params: readonly unknown[] },
  plan: Plan
) => ({
  plan,
  supported: source.supported,
  requirements: source.requirements,
  sql: (engine: Engine) => `select exists (${sqlFor(source, engine)}) as "ok"`,
  params: source.params,
  raw: (engine: Engine) => [{ ok: driverFlag(engine, true) }],
  rows: [{ ok: true }]
} as const)

export const scenarios = {
  ...direct,
  ...named("matches", compose(matches, true)),
  ...named("excludes", compose(excludes, false)),
  existsFullJoin: exists(direct.fullJoin, Query.select({ ok: Query.exists(direct.fullJoin.plan) })),
  existsRightJoin: exists(direct.rightJoin, Query.select({ ok: Query.exists(direct.rightJoin.plan) })),
  existsIntersection: exists(direct.intersection, Query.select({ ok: Query.exists(direct.intersection.plan) })),
  existsIntersectionAll: exists(direct.intersectionAll, Query.select({ ok: Query.exists(direct.intersectionAll.plan) })),
  existsQuantified: exists(direct.quantifiedComparison, Query.select({ ok: Query.exists(direct.quantifiedComparison.plan) })),
  existsLateral: exists(direct.lateral, Query.select({ ok: Query.exists(direct.lateral.plan) })),
  existsSeries: exists(direct.generateSeries, Query.select({ ok: Query.exists(direct.generateSeries.plan) })),
  existsDistinctOn: exists(direct.distinctOn, Query.select({ ok: Query.exists(direct.distinctOn.plan) }))
} as const

export type Scenario = typeof scenarios[keyof typeof scenarios]
export type Supported<D extends Engine> = Extract<Scenario, { supported: Record<D, true> }>

export const isSupported = <D extends Engine>(scenario: Scenario, engine: D): scenario is Supported<D> =>
  scenario.supported[engine]

export const expectedLookup = {
  sql: (engine: Engine) => {
    const id = engine === "postgres" ? "cast(? as int)" : "?"
    const mark = engine === "postgres" ? "cast(? as text)" : "?"
    return `with "item" as (${selectIds} where ("qb_checks"."id" = ${id})) select ${mark} as "mark", "item"."id" as "id" from "item"`
  }
}

export const expectedSql = (scenario: ExpectedSql, engine: Engine): string => {
  const sql = sqlFor(scenario, engine)
  if (engine === "mysql") return sql.replaceAll('"', "`")
  let index = 0
  return engine === "postgres" ? sql.replaceAll("?", () => `$${++index}`) : sql
}
