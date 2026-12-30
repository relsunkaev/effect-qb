import { expect, test } from "bun:test"
import * as Brand from "effect/Brand"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import { type BigIntString, Column, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Copy from "effect-qb/postgres/copy"

const files = Table.make('copy"files', {
  id: Column.int().pipe(Pg.Column.identityAlways),
  note: Column.text().pipe(Column.nullable),
  size: Column.bigint(),
  bytes: Pg.Column.bytea(),
  data: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString, message: Schema.String }))
})

const setup = 'create temporary table "copy""files" (' +
  'id int generated always as identity, note text, size bigint check (size > 0), bytes bytea, data jsonb)'
const read = 'select json_agg(t order by id) from (' +
  'select id, note, size::text, encode(bytes, \'hex\') as bytes, data from "copy""files") t'

// Use the libpq client in the integration fixture. One psql connection owns
// the temporary table, COPY protocol and final read, with no persistent writes.
const psql = (sql: string) => Sink.unwrap(Effect.gen(function*() {
  const child = yield* Effect.acquireRelease(
    Effect.sync(() => Bun.spawn([
      "docker", "compose", "-f", "docker-compose.integration.yml", "exec", "-T", "postgres",
      "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "effect_qb", "-d", "effect_qb_test",
      "-c", setup, "-c", sql, "-c", read
    ], { stdin: "pipe", stdout: "pipe", stderr: "pipe" })),
    child => Effect.promise(async () => {
      if (child.exitCode === null) child.kill()
      await child.exited
    })
  )
  const output = Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
  return Sink.forEach((chunk: Uint8Array) => Effect.tryPromise(async () => {
    child.stdin.write(chunk)
    await child.stdin.flush()
  })).pipe(Sink.mapEffect(() => Effect.tryPromise({
    try: async () => {
      await child.stdin.end()
      const [code, stdout, stderr] = await output
      if (code !== 0) throw new Error(stderr)
      return JSON.parse(stdout) as unknown
    },
    catch: cause => ({ _tag: "PsqlError" as const, cause })
  })))
}))

const copyFiles = Copy.insertStream(files, { columns: ["data", "size", "bytes", "note"], driver: psql })
const size = Brand.nominal<BigIntString>()
const base = {
  size: size("9007199254740993"), bytes: new Uint8Array([0, 255, 92]),
  data: { count: 12, message: "a\nb\t\\N" }
}

test("PostgreSQL COPY round-trips text, JSONB, bigint, bytea, SQL NULL and defaults", async () => {
  const notes = [null, "", "\\N", "\\.", "é\t🚀\r\n\\end"]
  const rows = Stream.fromIterable(notes.map(note => ({ ...base, note }))).pipe(Stream.rechunk(2))
  expect(await Effect.runPromise(rows.pipe(copyFiles))).toEqual(notes.map((note, i) => ({
    id: i + 1, note, size: base.size, bytes: "00ff5c", data: { ...base.data, count: "12" }
  })))
})

test("PostgreSQL COPY waits for a server-side constraint rejection", async () => {
  const rows = Stream.make({ ...base, note: null, size: size("-1") })
  const failure = await Effect.runPromise(rows.pipe(copyFiles, Effect.flip))
  expect(failure._tag).toBe("PsqlError")
  if (failure._tag === "PsqlError") expect(String(failure.cause)).toContain("violates check constraint")
})
