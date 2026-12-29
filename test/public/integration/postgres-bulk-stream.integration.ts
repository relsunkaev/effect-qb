import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { runPostgres, withPostgresLock } from "./helpers.ts"
import { target } from "./postgres-bulk-stream-probe.ts"

test("atomic bulk inserts consume executor streams without waiting for their own connection", () =>
  withPostgresLock(async () => {
    const child = Bun.spawn([process.execPath, import.meta.dir + "/postgres-bulk-stream-probe.ts"], {
      stdout: "inherit", stderr: "inherit"
    })
    const watchdog = setTimeout(() => child.kill(), 10_000)
    try {
      expect(await child.exited).toBe(0)
    } finally {
      clearTimeout(watchdog)
    }
  }), 20_000)

test("getter and non-enumerable values survive bulk writes while omitted fields use defaults", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_stream_copy (id int primary key, label text default 'default') on commit drop")
    yield* Pg.Bulk.insert(target, [{ id: 1, label: "old" }])
    let reads = 0
    class Input {
      id = 1
      get label() {
        reads++
        return "new"
      }
    }
    const hidden = Object.defineProperty({ id: 2 }, "label", { value: "hidden" })
    const rows = yield* Pg.Bulk.upsert(target, [new Input(), hidden, { id: 3 }], {
      target: "id", update: { label: Query.excluded(target.label) }, returning: { id: target.id, label: target.label }
    })
    expect(rows).toEqual([{ id: 1, label: "new" }, { id: 2, label: "hidden" }, { id: 3, label: "default" }])
    expect(reads).toBe(1)

    const proxy = new Proxy({ id: 1, label: "proxy" }, { ownKeys: () => ["id"] })
    expect(yield* Pg.Bulk.upsert(target, [proxy], {
      target: "id", update: { label: Query.excluded(target.label) }, returning: { label: target.label }
    })).toEqual([{ label: "proxy" }])

    const broken = { id: 5, get label(): string { throw new Error("broken accessor") } }
    const failure = yield* Effect.flip(Pg.Bulk.insert(target, [{ id: 4 }, broken]))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row", rowIndex: 1 })
  }))))
