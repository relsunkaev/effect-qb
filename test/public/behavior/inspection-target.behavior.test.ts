import { SqliteClient } from "@effect/sql-sqlite-bun"
import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Query as Q, Table } from "effect-qb"
import * as Inspection from "effect-qb/inspection"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Trigram from "effect-qb/postgres/trigram"
import * as Vector from "effect-qb/postgres/vector"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("items", { id: Column.int(), note: Column.text() })
const insert = Q.insert(items, { id: 1, note: "private" }).pipe(Q.returning({ id: items.id }))

test("a compatible target preserves the exact plan, SQL and returned SQLite rows", () => {
  const checked = insert.pipe(Inspection.forTarget({ dialect: "sqlite", serverVersion: [3, 35] }))
  expect(checked).toBe(insert)
  expect(Sq.Renderer.make().render(checked)).toEqual(Sq.Renderer.make().render(insert))
  const db = Sq.Executor.make()
  return Effect.runPromise(Effect.gen(function*() {
    yield* db.execute(Q.createTable(items))
    expect(yield* db.execute(checked)).toEqual([{ id: 1 }])
    expect(yield* db.execute(Q.select({ id: items.id }).pipe(Q.from(items)))).toEqual([{ id: 1 }])
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
})

test("dynamic deployment checks share the policy's complete errors before execution", () => {
  const targets: readonly Inspection.Target[] = [
    { dialect: "sqlite", serverVersion: [3, 34, 99], disabledFeatures: ["returning"] },
    { dialect: "mysql" }
  ]
  for (const target of targets) {
    const issues = Inspection.check(Q.analyze(insert), target)
    expect(issues.length).toBeGreaterThan(0)
    expect(() => insert.pipe(Inspection.forTarget(target))).toThrow(Inspection.IncompatibleTargetError)
    try {
      insert.pipe(Inspection.forTarget(target))
    } catch (error) {
      if (!(error instanceof Inspection.IncompatibleTargetError)) throw error
      expect(error.issues).toEqual(issues)
      expect(JSON.stringify(error)).not.toContain("private")
    }
  }
  const invalid: Inspection.Target = { dialect: "sqlite", serverVersion: [3, NaN] }
  expect(() => insert.pipe(Inspection.forTarget(invalid))).toThrow(RangeError)
})

test("nested reads keep the base table and schema, writes keep the mutation target", () => {
  const audit = Table.alias(Pg.Schema.make("audit").table("events", { id: Column.int() }), "old")
  const read = Q.select({ id: items.id }).pipe(Q.from(items), Q.leftJoin(audit, Q.eq(items.id, audit.id)))
  const cte = read.pipe(Q.with("history"))
  const nested = Q.analyze(Q.select({ id: cte.id }).pipe(Q.from(cte)))
  expect(nested.reads).toEqual(["items", "audit.events"])
  expect(nested.writes).toEqual([])
  const changed = Q.analyze(Q.update(items, { note: "changed" }).pipe(Q.from(audit)))
  expect(changed.reads).toEqual(["audit.events"])
  expect(changed.writes).toEqual(["items"])
  expect(Q.analyze(Q.createTable(items)).writes).toEqual(["items"])
  expect(Q.analyze(Q.delete(audit)).writes).toEqual(["audit.events"])
  expect(Q.analyze(Q.select({ exists: Q.exists(read) })).reads).toEqual(nested.reads)
})

test("typed routine and nested datatype extensions match runtime traversal", () => {
  const docs = Table.make("docs", {
    title: Column.text(), embedding: Vector.column(3), history: Vector.column(3).pipe(Pg.Column.array())
  })
  const query = Q.select({
    embedding: docs.embedding, score: Trigram.similarity(docs.title, "private")
  }).pipe(Q.from(docs))
  expect(Q.analyze(query).extensions).toEqual(["vector", "pg_trgm"])
  expect(Q.analyze(Q.select({ history: docs.history }).pipe(Q.from(docs))).extensions).toEqual(["vector"])
  expect(Q.analyze(Q.createTable(docs)).extensions).toEqual(["vector"])
  expect(query.pipe(Inspection.forTarget({ dialect: "postgres" }))).toBe(query)
  expect(query.pipe(Inspection.forTarget({ dialect: "postgres", extensions: ["pg_trgm", "vector"] }))).toBe(query)
  const extensions: string[] = ["pg_trgm"]
  expect(() => query.pipe(Inspection.forTarget({ dialect: "postgres", extensions }))).toThrow(Inspection.IncompatibleTargetError)
})

test("a dynamic extension name is checked when the query reaches the target", () => {
  const extension: string = "my_extension"
  const custom = Pg.Type.define({ name: "metadata", extension, schema: Schema.String })
  const records = Table.make("records", { value: custom.column() })
  const query = Q.select({ value: records.value }).pipe(Q.from(records))
  expect(Q.analyze(query).extensions).toEqual(["my_extension"])
  expect(() => query.pipe(Inspection.forTarget({ dialect: "postgres", extensions: [] })))
    .toThrow(Inspection.IncompatibleTargetError)
  expect(query.pipe(Inspection.forTarget({ dialect: "postgres", extensions: ["my_extension"] }))).toBe(query)
})

test("PostgreSQL and MySQL render supported queries at their exact version thresholds", () => {
  const archive = Table.make("archive", { id: Column.int() })
  const merge = Q.merge(items, archive, Q.eq(items.id, archive.id), { whenMatched: { delete: true } })
  const read = Q.select({ id: items.id }).pipe(Q.from(items))
  const except = Q.except(read, read)
  const mysql = except.pipe(Inspection.forTarget({ dialect: "mysql", serverVersion: [8, 0, 31] }))
  const postgres = merge.pipe(Inspection.forTarget({ dialect: "postgres", serverVersion: [15] }))
  expect(My.Renderer.make().render(mysql).sql).toContain("except")
  expect(Pg.Renderer.make().render(postgres).sql).toContain("merge")
  const olderMySql: Inspection.Target = { dialect: "mysql", serverVersion: [8, 0, 30] }
  const olderPostgres: Inspection.Target = { dialect: "postgres", serverVersion: [14, 9] }
  expect(() => except.pipe(Inspection.forTarget(olderMySql))).toThrow(Inspection.IncompatibleTargetError)
  expect(() => merge.pipe(Inspection.forTarget(olderPostgres))).toThrow(Inspection.IncompatibleTargetError)
})
