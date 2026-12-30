import { expect, test } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import { Column, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Copy from "effect-qb/postgres/copy"

const logs = Table.make("logs", { message: Column.text(), id: Column.int().pipe(Pg.Column.identityAlways) })
const bytes = () => Sink.collect<Uint8Array>()
const text = (chunks: Uint8Array[]) => chunks.map(chunk => new TextDecoder().decode(chunk)).join("")

test("COPY can require a validated producer and still checks selected columns", async () => {
  const sink = Copy.into(logs, { columns: ["message"], driver: bytes, validated: true })
  const row = { message: "hello" }
  const source = Stream.make(row).pipe(Pg.Bulk.validateRows(logs))
  expect(text(await Effect.runPromise(Stream.run(source, sink)))).toBe("hello\n")
  const unchecked = await Effect.runPromise(Stream.make(row as never).pipe(Stream.run(sink), Effect.flip))
  expect(unchecked).toMatchObject({ _tag: "CopyError", reason: "invalid-row", rowIndex: 0 })
  const hidden = { ...row, typo: true }
  const wide: Stream.Stream<typeof row> = Stream.make(hidden)
  const failure = await Effect.runPromise(wide.pipe(Pg.Bulk.validateRows(logs), Stream.run(sink), Effect.flip))
  expect(failure).toMatchObject({ _tag: "BulkRowError", rowIndex: 0 })
})

test("insertStream preserves the driver result and rejects extra fields hidden by a widened type", async () => {
  const copy = Copy.insertStream(logs, { columns: ["message"], driver: bytes })
  const chunks = await Effect.runPromise(Stream.make({ message: "one" }, { message: "two" }).pipe(copy))
  expect(text(chunks)).toBe("one\ntwo\n")
  const raw = { message: "oops", typo: true }
  const widened: Stream.Stream<{ message: string }> = Stream.make(raw)
  expect(await Effect.runPromise(widened.pipe(copy, Effect.flip))).toMatchObject({
    _tag: "CopyError", reason: "invalid-row", column: "typo", rowIndex: 0
  })
})

test("COPY quotes physical identifiers and applies column codecs before text escaping", async () => {
  const records = Pg.Schema.make('My"Schema', { casing: { tables: "snake_case", columns: "snake_case" } })
    .table("LogEntry", {
      eventId: Column.int().pipe(Column.driverValueMapping({ toDriver: n => Number(n) + 1 })),
      data: Pg.Column.jsonb(Schema.Struct({ count: Schema.NumberFromString })),
      note: Column.text().pipe(Column.nullable),
      rawData: Pg.Column.bytea()
    })
  const statements: string[] = []
  const sink = Copy.into(records, {
    columns: ["data", "eventId", "rawData", "note"],
    driver: sql => {
      statements.push(sql)
      return bytes()
    }
  })
  expect(statements).toEqual([])
  const row = { eventId: 1, data: { count: 42 }, rawData: new Uint8Array([0, 255]) }
  const chunks = await Effect.runPromise(Stream.make(
    { ...row, note: "π\t\r\n\\N" },
    { ...row, note: null },
    { ...row, note: "" }
  ).pipe(Stream.rechunk(2), Stream.run(sink)))
  expect(statements).toEqual([
    "copy \"My\"\"Schema\".\"log_entry\" (\"data\", \"event_id\", \"raw_data\", \"note\") from stdin with (format text, encoding 'UTF8')"
  ])
  expect(chunks).toHaveLength(2)
  const beforeNote = '{"count":"42"}\t2\t\\\\x00ff\t'
  expect(text(chunks)).toBe(beforeNote + "π\\t\\r\\n\\\\N\n" + beforeNote + "\\N\n" + beforeNote + "\n")
})

test("COPY protects control lines and keeps JSON null distinct from SQL NULL", async () => {
  const sink = Copy.into(logs, { columns: ["message"], driver: bytes })
  const data = Stream.make({ message: "\\." }, { message: "\\N" }, { message: "a\\tb" })
  expect(text(await Effect.runPromise(Stream.run(data, sink)))).toBe("\\\\.\n\\\\N\na\\\\tb\n")
  const table = Table.make('t"t', {
    'c"c': Pg.Column.jsonb(Schema.NullOr(Schema.Number)),
    other: Pg.Column.jsonb(Schema.Number).pipe(Column.nullable)
  })
  const nulls = Copy.into(table, { columns: ['c"c', "other"], driver: sql => {
    expect(sql).toStartWith('copy "t""t" ("c""c", "other")')
    return bytes()
  } })
  expect(text(await Effect.runPromise(Stream.run(Stream.make({ 'c"c': null, other: null }), nulls)))).toBe("null\t\\N\n")
})

test("COPY checks untyped configuration before opening the driver", async () => {
  const arrays = Table.make("lists", { tags: Column.int().pipe(Pg.Column.array()) })
  let opens = 0
  const driver = () => { opens++; return bytes() }
  for (const columns of [[], ["id"], ["message", "id"], ["message", "bogus"], ["message", "message"]]) {
    const sink = Copy.into(logs, { columns: columns as never, driver })
    expect(await Effect.runPromise(Effect.flip(Stream.run(Stream.empty, sink)))).toMatchObject({
      _tag: "CopyError", reason: "invalid-configuration"
    })
  }
  const invalid = Copy.into(arrays, { columns: ["tags"] as never, driver })
  expect(await Effect.runPromise(Effect.flip(Stream.run(Stream.empty, invalid)))).toMatchObject({
    _tag: "CopyError", reason: "invalid-configuration"
  })
  expect(opens).toBe(0)
})

test("COPY reports malformed rows across chunks and restarts row numbering on reuse", async () => {
  const sink = Copy.into(logs, { columns: ["message"], driver: bytes })
  const badRows = [null, {}, { message: undefined }, { message: 123 }, { message: "\0" },
    { message: "\ud800" }, { message: "ok", id: 0 }, { message: "ok", unknown: true }]
  for (const row of badRows) {
    const data = Stream.make({ message: "a" }, { message: "b" }, row as never).pipe(Stream.rechunk(2))
    expect(await Effect.runPromise(Effect.flip(Stream.run(data, sink)))).toMatchObject({
      _tag: "CopyError", reason: "invalid-row", rowIndex: 2
    })
  }
  expect(await Effect.runPromise(Stream.run(Stream.empty, sink))).toEqual([])
})

test("COPY preserves driver errors and backpressure", async () => {
  let pulled = 0
  const failed = { _tag: "DriverFailed" }
  const driver = () => Sink.forEach((_chunk: Uint8Array) => Effect.fail(failed))
  const sink = Copy.into(logs, { columns: ["message"], driver })
  const source = Stream.fromEffectRepeat(Effect.sync(() => ({ message: String(++pulled) })))
  expect(await Effect.runPromise(Effect.flip(Stream.run(source, sink)))).toBe(failed)
  expect(pulled).toBe(1)
})

test("COPY releases the driver on source failure, encoding failure and interruption", () =>
  Effect.runPromise(Effect.gen(function*() {
    const writing = yield* Deferred.make<void>()
    const exits: string[] = []
    const driver = () => Sink.unwrap(Effect.acquireRelease(
      Effect.succeed(Sink.forEach((_bytes: Uint8Array) => Deferred.succeed(writing, undefined))),
      (_, exit) => Effect.sync(() => { exits.push(exit._tag) })
    ))
    const sink = Copy.into(logs, { columns: ["message"], driver })
    const source = Stream.make({ message: "first" })
    const interrupted = yield* source.pipe(Stream.concat(Stream.never), Stream.run(sink), Effect.forkChild)
    yield* Deferred.await(writing)
    yield* Fiber.interrupt(interrupted)
    const failed = source.pipe(Stream.concat(Stream.fail("source error")))
    expect(yield* Effect.flip(Stream.run(failed, sink))).toBe("source error")
    expect(yield* Effect.flip(Stream.run(Stream.make({ message: "\0" }), sink))).toMatchObject({
      _tag: "CopyError", column: "message"
    })
    yield* Stream.run(source, sink)
    expect(exits).toEqual(["Failure", "Failure", "Failure", "Success"])
  })))
