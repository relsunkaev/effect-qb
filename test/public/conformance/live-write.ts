import { deepStrictEqual, equal } from "node:assert"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Executor, Query, Statement, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import type { Engine } from "./scenarios.js"
import { supportsWrite, writeScenarios, type SupportedWrite } from "./writes.js"

type Write = Effect.Effect<readonly unknown[], unknown, SqlClient.SqlClient>

const dest = Table.make("qb_dest", { id: Column.int(), score: Column.int() })
const setScores = Statement.make({ score: dest.score }, ({ score }) =>
  Query.update(dest, { score }).pipe(Query.allowAllRows)
)
const clear = Query.delete(dest)

// Exercise the same opt-in through published Node drivers and the Bun test clients.
const checkMutationPolicy = (engine: Engine) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const renderer = { postgres: Pg.Renderer.make(), mysql: My.Renderer.make(), sqlite: Sq.Renderer.make() }[engine]
  const writer = Executor.fromSqlClient(renderer).pipe(Executor.requireMutationFilter)
  const scores = () => sql.unsafe<{ score: number }>("select score from qb_dest order by id")
    .pipe(Effect.map(rows => rows.map(row => row.score)))
  yield* sql.unsafe("insert into qb_dest values (1, 10), (2, 20)")
  const approved = clear.pipe(Query.allowAllRows)
  // @ts-expect-error Exercise the runtime guard for callers without static checks.
  const rejected = yield* Effect.flip(writer.execute(clear))
  equal(rejected._tag, "QueryPolicyError")
  deepStrictEqual(yield* scores(), [10, 20])
  yield* writer.prepare(setScores).execute({ score: 42 })
  deepStrictEqual(yield* scores(), [42, 42])
  yield* writer.execute(approved)
  deepStrictEqual(yield* scores(), [])
})

const checkClient = (engine: Engine) => Effect.gen(function*() {
  const insert = Query.insert(dest, { id: 1, score: 31 })
  const read = Query.select({ score: dest.score }).pipe(Query.from(dest))
  const expected = [{ score: 31 }]
  const update = Query.update(dest, { score: 32 }).pipe(Query.where(Query.eq(dest.id, 1)))
  if (engine === "postgres") {
    const db = Pg.Executor.fromClient()
    yield* Effect.gen(function*() {
      equal((yield* db.executeResult(insert)).affectedRows, 1)
      deepStrictEqual(yield* db.executeResult(read), { rows: expected })
      deepStrictEqual(yield* Stream.runCollect(db.stream(read)), expected)
      deepStrictEqual(yield* db.prepare(update).executeResult, { rows: [], affectedRows: 1 })
    }).pipe(Effect.provide(Pg.Executor.clientLayer()))
    yield* Pg.Transaction.run(tx => {
      equal(tx.streaming, "transaction-cursor")
      return Stream.runCollect(tx.stream(read)).pipe(Effect.map(rows => deepStrictEqual(rows, [{ score: 32 }])))
    })
  } else if (engine === "mysql") {
    const db = My.Executor.fromClient()
    yield* Effect.gen(function*() {
      equal((yield* db.executeResult(insert)).affectedRows, 1)
      deepStrictEqual(yield* db.executeResult(read), { rows: expected })
      deepStrictEqual(yield* Stream.runCollect(db.stream(read)), expected)
      deepStrictEqual(yield* db.prepare(update).executeResult, { rows: [], affectedRows: 1 })
    }).pipe(Effect.provide(My.Executor.clientLayer()))
  } else {
    const db = Sq.Executor.fromClient()
    yield* Effect.gen(function*() {
      deepStrictEqual(yield* db.executeResult(insert), { rows: [] })
      deepStrictEqual(yield* db.executeResult(read), { rows: expected })
      deepStrictEqual(yield* Stream.runCollect(db.stream(read)), expected)
      deepStrictEqual(yield* db.prepare(update).executeResult, { rows: [] })
    }).pipe(Effect.provide(Sq.Executor.clientLayer()))
  }
})

export const exercise = <D extends Engine>(
  engine: D,
  executions: (scenario: SupportedWrite<D>) => { direct: Write, prepared: Write }
) => Effect.scoped(Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  // MySQL TRUNCATE commits implicitly. Release both fixtures even when a
  // statement or assertion fails instead of relying on transaction rollback.
  yield* Effect.acquireRelease(
    sql.unsafe("create table qb_dest (id int primary key, score int not null)"),
    () => sql.unsafe("drop table qb_dest").pipe(Effect.orDie)
  )
  yield* Effect.acquireRelease(
    sql.unsafe("create table qb_src (id int primary key, score int not null)"),
    () => sql.unsafe("drop table qb_src").pipe(Effect.orDie)
  )
  yield* checkMutationPolicy(engine)
  yield* checkClient(engine)
  for (const [name, scenario] of Object.entries(writeScenarios)) {
    if (!supportsWrite(scenario, engine)) continue
    for (const [mode, run] of Object.entries(executions(scenario))) {
      const label = `${engine} ${name} ${mode}`
      yield* sql.unsafe("delete from qb_dest")
      yield* sql.unsafe("delete from qb_src")
      yield* sql.unsafe("insert into qb_dest values (1, 10), (2, 20)")
      yield* sql.unsafe("insert into qb_src values (1, 30), (3, 40)")
      deepStrictEqual(yield* run, [], label)
      const dest = yield* sql.unsafe<{ id: number, score: number }>("select id, score from qb_dest order by id")
      const src = yield* sql.unsafe<{ id: number, score: number }>("select id, score from qb_src order by id")
      deepStrictEqual(dest.map(({ id, score }) => [id, score]), scenario.dest, `${label} destination`)
      deepStrictEqual(src.map(({ id, score }) => [id, score]),
        "src" in scenario ? scenario.src : [[1, 30], [3, 40]], `${label} source`)
    }
  }
}))
