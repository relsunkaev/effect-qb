import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { introspectPostgresSchema } from "../../../packages/database/src/internal/postgres-introspector.js"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("postgres orders sequence dependencies, preserves counter position and ignores owned and external counters", async () => {
  const program = Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const schema = Pg.Schema.make("qb_sequences")
    const source = (start: bigint) => {
      const ids = schema.sequence("z_ids", { start, increment: 5 })
      return Pg.Metadata.fromDiscoveredValues([
        schema.table("a_items", { id: Pg.Column.int8().pipe(Column.default(Pg.Function.nextVal(ids))) }),
        ids
      ])
    }
    const catalog = () => introspectPostgresSchema({ schemas: ["qb_sequences"] })
    const desired = source(9007199254740993n)
    const up = planPostgresSchemaDiff(desired, yield* catalog())
    expect(up.safeChanges.map(change => change.kind)).toEqual(["createSchema", "createSequence", "createTable"])
    for (const change of up.safeChanges) yield* sql.unsafe(change.sql!)
    const next = () => sql.unsafe(`insert into qb_sequences.a_items default values returning id::text as id`)
    expect(yield* next()).toEqual([{ id: "9007199254740993" }])
    expect(planPostgresSchemaDiff(desired, yield* catalog()).changes).toEqual([])
    const updated = source(42n)
    const alter = planPostgresSchemaDiff(updated, yield* catalog())
    expect(alter.safeChanges.map(change => change.kind)).toEqual(["alterSequence"])
    yield* sql.unsafe(alter.safeChanges[0]!.sql!)
    expect(yield* next()).toEqual([{ id: "9007199254740998" }])
    expect(planPostgresSchemaDiff(updated, yield* catalog()).changes).toEqual([])

    yield* sql.unsafe("create sequence qb_sequences.external")
    yield* sql.unsafe("create table qb_sequences.owned (a serial, b int generated always as identity)")
    const observed = yield* catalog()
    expect(observed.sequences?.map(sequence => sequence.name)).toEqual(["external", "z_ids"])
    expect(planPostgresSchemaDiff(updated, observed).changes.some(change => change.kind === "dropSequence")).toBe(false)
    const subset = yield* introspectPostgresSchema({ schemas: ["qb_sequences"], tables: ["a_items"] })
    expect(subset.sequences?.map(sequence => sequence.name)).toEqual(["z_ids"])

    yield* sql.unsafe("create domain qb_sequences.invoice_id as bigint default nextval('qb_sequences.z_ids')")
    yield* sql.unsafe("create table qb_sequences.invoices (id qb_sequences.invoice_id)")
    const invoices = yield* introspectPostgresSchema({ schemas: ["qb_sequences"], tables: ["invoices"] })
    expect(invoices.sequences?.map(sequence => sequence.name)).toEqual(["z_ids"])
  })
  const cleanup = Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("drop schema if exists qb_sequences cascade").pipe(Effect.orDie)
  })
  await withPostgresLock(() => runPostgres(program.pipe(Effect.ensuring(cleanup))))
})
