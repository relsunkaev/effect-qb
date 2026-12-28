import { Column, Query as Q, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import type { Engine } from "./scenarios.js"

const all = { postgres: true, mysql: true, sqlite: true } as const
const servers = { postgres: true, mysql: true, sqlite: false } as const
const exceptMysql = { postgres: true, mysql: false, sqlite: true } as const
const postgres = { postgres: true, mysql: false, sqlite: false } as const
const mysql = { postgres: false, mysql: true, sqlite: false } as const

const dest = Table.make("qb_dest", { id: Column.int().pipe(Column.primaryKey), score: Column.int() })
const src = Table.make("qb_src", { id: Column.int().pipe(Column.primaryKey), score: Column.int() })
const join = Q.eq(dest.id, src.id)
const insert = Q.insert(dest, { id: 1, score: 45 })
const update = Q.update(dest, { score: 50 })
const insertSql = 'insert into "qb_dest" ("id", "score") values (?, ?)'
const joinSql = '("qb_dest"."id" = "qb_src"."id")'
const updated = [[1, 50], [2, 20]] as const

// Each run starts with destination rows [1, 10], [2, 20] and source rows
// [1, 30], [3, 40]. Expectations include every remaining row after a write.
export const writeScenarios = {
  merge: {
    plan: Q.merge(dest, src, join, {
      whenMatched: { update: { score: src.score } },
      whenNotMatched: { values: { id: src.id, score: src.score } }
    }),
    supported: postgres,
    requirements: ["merge"],
    sql: `merge into "qb_dest" using "qb_src" on ${joinSql} when matched then update set "score" = "qb_src"."score" when not matched then insert ("id", "score") values ("qb_src"."id", "qb_src"."score")`,
    params: [],
    dest: [[1, 30], [2, 20], [3, 40]]
  },
  truncate: {
    plan: Q.truncate(dest),
    supported: servers,
    requirements: ["truncate"],
    sql: 'truncate table "qb_dest"',
    params: [],
    dest: []
  },
  truncateOptions: {
    plan: Q.truncate(dest, { restartIdentity: true, cascade: true }),
    supported: postgres,
    requirements: ["truncate", "truncateOptions"],
    sql: 'truncate table "qb_dest" restart identity cascade',
    params: [],
    dest: []
  },
  insertConflict: {
    plan: insert.pipe(Q.onConflict("id", { update: { score: 50 } })),
    supported: all,
    requirements: ["insertConflict"],
    sql: (engine: Engine) => engine === "mysql"
      ? `${insertSql} on duplicate key update "score" = ?`
      : `${insertSql} on conflict ("id") do update set "score" = ?`,
    params: [1, 45, 50],
    dest: updated
  },
  conflictWhere: {
    plan: insert.pipe(Pg.Query.onConflict("id", {
      update: { score: 50 }, where: Q.gt(dest.score, 15)
    })),
    supported: exceptMysql,
    requirements: ["insertConflict", "conflictWhere"],
    sql: `${insertSql} on conflict ("id") do update set "score" = ? where ("qb_dest"."score" > ?)`,
    params: [1, 45, 50, 15],
    dest: [[1, 10], [2, 20]]
  },
  conflictConstraint: {
    plan: insert.pipe(Pg.Query.onConflict({ constraint: "qb_dest_pkey" }, { update: { score: 50 } })),
    supported: postgres,
    requirements: ["insertConflict", "conflictConstraint"],
    sql: `${insertSql} on conflict on constraint "qb_dest_pkey" do update set "score" = ?`,
    params: [1, 45, 50],
    dest: updated
  },
  // Both tables expose score. The joined MySQL assignment must identify its target.
  joinedUpdate: {
    plan: Q.update(dest, { score: src.score }).pipe(Q.innerJoin(src, join), Q.where(Q.gt(src.score, 15))),
    supported: all,
    requirements: ["joinedUpdate"],
    sql: (engine: Engine) => engine === "mysql"
      ? `update "qb_dest" inner join "qb_src" on ${joinSql} set "qb_dest"."score" = "qb_src"."score" where ("qb_src"."score" > ?)`
      : `update "qb_dest" set "score" = "qb_src"."score" from "qb_src" where ${joinSql} and ("qb_src"."score" > ?)`,
    params: [15],
    dest: [[1, 30], [2, 20]]
  },
  joinedDelete: {
    plan: Q.delete(dest).pipe(Q.innerJoin(src, join), Q.where(Q.gt(src.score, 15))),
    supported: servers,
    requirements: ["joinedDelete"],
    sql: (engine: Engine) => engine === "mysql"
      ? `delete "qb_dest" from "qb_dest" inner join "qb_src" on ${joinSql} where ("qb_src"."score" > ?)`
      : `delete from "qb_dest" using "qb_src" where ${joinSql} and ("qb_src"."score" > ?)`,
    params: [15],
    dest: [[2, 20]]
  },
  multiUpdate: {
    plan: My.Query.update([dest, src] as const, {
      qb_dest: { score: 50 }, qb_src: { score: 60 }
    }).pipe(Q.where(join)),
    supported: mysql,
    requirements: ["multiUpdate"],
    sql: `update "qb_dest", "qb_src" set "qb_dest"."score" = ?, "qb_src"."score" = ? where ${joinSql}`,
    params: [50, 60],
    dest: updated,
    src: [[1, 60], [3, 40]]
  },
  multiDelete: {
    plan: My.Query.delete([dest, src] as const).pipe(Q.where(join)),
    supported: mysql,
    requirements: ["multiDelete"],
    sql: `delete "qb_dest", "qb_src" from "qb_dest", "qb_src" where ${joinSql}`,
    params: [],
    dest: [[2, 20]],
    src: [[3, 40]]
  },
  mysqlMutationModifier: {
    plan: update.pipe(My.Query.ignore, Q.where(Q.eq(dest.id, 1))),
    supported: mysql,
    requirements: ["mysqlMutationModifier"],
    sql: 'update ignore "qb_dest" set "score" = ? where ("qb_dest"."id" = ?)',
    params: [50, 1],
    dest: updated
  },
  mysqlMutationOrder: {
    plan: update.pipe(My.Query.orderBy(dest.id, "desc")),
    supported: mysql,
    requirements: ["mysqlMutationOrder"],
    sql: 'update "qb_dest" set "score" = ? order by "qb_dest"."id" desc',
    params: [50],
    dest: [[1, 50], [2, 50]]
  },
  mysqlMutationLimit: {
    plan: Q.delete(dest).pipe(My.Query.orderBy(dest.id, "desc"), My.Query.limit(1)),
    supported: mysql,
    requirements: ["mysqlMutationOrder", "mysqlMutationLimit"],
    sql: 'delete from "qb_dest" order by "qb_dest"."id" desc limit 1',
    params: [],
    dest: [[1, 10]]
  }
} as const

type Scenario = typeof writeScenarios[keyof typeof writeScenarios]
export type SupportedWrite<D extends Engine> = Extract<Scenario, { supported: Record<D, true> }>
export const supportsWrite = <D extends Engine>(scenario: Scenario, engine: D): scenario is SupportedWrite<D> =>
  scenario.supported[engine]

// These features are supported individually. MySQL rejects ORDER BY and LIMIT
// on a mutation with multiple table references, in either composition order.
export const invalidMysqlWrites = {
  joinedOrder: writeScenarios.joinedUpdate.plan.pipe(My.Query.orderBy(dest.id)),
  joinedLimit: writeScenarios.joinedDelete.plan.pipe(My.Query.limit(1)),
  orderThenJoin: update.pipe(My.Query.orderBy(dest.id), Q.innerJoin(src, join)),
  limitThenJoin: Q.delete(dest).pipe(My.Query.limit(1), Q.innerJoin(src, join)),
  multiOrder: writeScenarios.multiDelete.plan.pipe(My.Query.orderBy(dest.id)),
  multiLimit: writeScenarios.multiUpdate.plan.pipe(My.Query.limit(1)),
  fromLimit: update.pipe(Q.from(src), Q.where(join), My.Query.limit(1))
} as const
