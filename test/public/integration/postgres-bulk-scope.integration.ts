import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import * as SqlClient from "effect/sql/SqlClient"
import { Casing, Column, Index, Query, Selection, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import { unsafeNever } from "../../helpers/unsafe.ts"
import { runPostgres } from "./helpers.ts"

test("ordinary conflict actions bind EXCLUDED to the insert target across SELECTs", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const target = Table.make("qb_scope_orders", {
      id: Column.int().pipe(Column.primaryKey), amount: Column.int()
    })
    const other = Pg.Schema.make("audit").table("qb_scope_orders", {
      amount: Column.int(), missing: Column.int()
    })
    yield* sql.unsafe("create temporary table qb_scope_orders (id int primary key, amount int) on commit drop")
    yield* sql.unsafe("insert into qb_scope_orders values (1, 10)")
    const row = { id: 1, amount: 22 }
    const render = Pg.Renderer.make().render
    for (const amount of [
      Query.excluded(other.amount),
      Query.coalesce(Query.scalar(Query.select({ value: Query.excluded(other.missing) })), 0)
    ]) {
      const update = { amount: unsafeNever(amount) }
      expect(() => render(Query.upsert(target, row, "id", update))).toThrow(/does not belong/)
      expect(() => render(Query.insert(target, row).pipe(Query.onConflict("id", { update })))).toThrow(/does not belong/)
    }
    const value = Query.excluded(target.amount)
    const update = { amount: Query.coalesce(Query.scalar(Query.select({ value })), 0) }
    yield* Pg.Executor.make().execute(Query.upsert(target, row, "id", update))
    expect(yield* sql.unsafe("select amount from qb_scope_orders")).toEqual([{ amount: 22 }])
  }))))

test("a local alias cannot divert EXCLUDED to another row", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const target = Table.make("qb_scope_target", {
      id: Column.int().pipe(Column.primaryKey), amount: Column.int()
    })
    const source = Table.make("qb_scope_source", { amount: Column.int() })
    yield* sql.unsafe("create temporary table qb_scope_target (id int primary key, amount int) on commit drop")
    yield* sql.unsafe("create temporary table qb_scope_source (amount int) on commit drop")
    yield* sql.unsafe("insert into qb_scope_source values (999)")
    yield* Pg.Bulk.insert(target, [{ id: 1, amount: 0 }])

    const rows = [{ id: 1, amount: 10 }]
    const key = { target: "id", returning: { amount: target.amount } } as const
    const local = Table.alias(source, "excluded")
    const incoming = Query.select({ amount: Query.excluded(target.amount) })
    const visible = incoming.pipe(Query.from(Table.alias(source, "existing")))
    expect(yield* Pg.Bulk.upsert(target, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(visible), 0) }
    })).toEqual([{ amount: 10 }])

    const hidden = incoming.pipe(Query.from(local))
    const failure = yield* Effect.flip(Pg.Bulk.upsert(target, rows, {
      ...key, update: unsafeNever({ amount: Query.coalesce(Query.scalar(hidden), 0) })
    }))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    expect(yield* sql.unsafe("select amount from qb_scope_target")).toEqual([{ amount: 10 }])

    // The local alias and the outer conflict column can coexist in one expression.
    const explicit = Query.select({ amount: local.amount }).pipe(Query.from(local))
    expect(yield* Pg.Bulk.upsert(target, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(explicit), Query.excluded(target.amount)) }
    })).toEqual([{ amount: 999 }])
  }))))

test("a same-named table, derived alias or CTE cannot capture a correlated update", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const target = Table.make("qb_scope_events", {
      id: Column.int().pipe(Column.primaryKey), amount: Column.int()
    })
    const archive = Table.make("qb_scope_archive", { id: Column.int(), amount: Column.int() })
    yield* sql.unsafe("create temporary table qb_scope_events (id int primary key, amount int) on commit drop")
    yield* sql.unsafe("create temporary table qb_scope_archive (id int, amount int) on commit drop")
    yield* sql.unsafe("insert into qb_scope_archive values (1, 999)")
    yield* Pg.Bulk.insert(target, [{ id: 1, amount: 10 }])

    const rows = [{ id: 1, amount: 22 }]
    const key = { target: "id", returning: { amount: target.amount } } as const
    const archived = Query.select({ amount: archive.amount }).pipe(Query.from(archive))
    const alias = Table.alias(archive, "qb_scope_events")
    const derived = Query.as(archived, "qb_scope_events")
    const cte = Query.with(archived, "qb_scope_events")
    const existing = Query.select({ amount: target.amount })
    const joined = archived.pipe(Query.innerJoin(alias, unsafeNever(Query.eq(archive.id, target.id))))
    expect(() => Pg.Renderer.make().render(joined)).toThrow(/does not belong/)
    expect(yield* Pg.Bulk.upsert(target, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(existing.pipe(Query.from(archive))), 0) }
    })).toEqual([{ amount: 10 }])
    for (const source of [alias, derived, cte]) {
      const wrong = existing.pipe(Query.from(unsafeNever(source)))
      const failure = yield* Effect.flip(Pg.Bulk.upsert(target, rows, {
        ...key, update: unsafeNever({ amount: Query.coalesce(Query.scalar(wrong), 0) })
      }))
      expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    }
    expect(yield* sql.unsafe("select amount from qb_scope_events")).toEqual([{ amount: 10 }])

    const explicit = Query.select({ amount: derived.amount }).pipe(Query.from(derived))
    expect(yield* Pg.Bulk.upsert(target, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(explicit), 0) }
    })).toEqual([{ amount: 999 }])
  }))))

test("a local SQL alias cannot capture a correlated column after casing", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const orders = Casing.make("snake_case").table("QbOrders", {
      id: Column.int().pipe(Column.primaryKey), amount: Column.int()
    })
    const archive = Table.make("qb_order_archive", { amount: Column.int() })
    const local = Table.alias(archive, "qb_orders")
    yield* sql.unsafe("create temporary table qb_orders (id int primary key, amount int) on commit drop")
    yield* sql.unsafe("create temporary table qb_order_archive (amount int) on commit drop")
    yield* sql.unsafe("insert into qb_order_archive values (999)")
    yield* Pg.Bulk.insert(orders, [{ id: 1, amount: 10 }])
    const rows = [{ id: 1, amount: 22 }]
    const key = { target: "id", returning: { amount: orders.amount } } as const
    const hidden = Query.select({ amount: orders.amount }).pipe(Query.from(local))
    const failure = yield* Effect.flip(Pg.Bulk.upsert(orders, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(hidden), 0) }
    }))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    expect(yield* sql.unsafe("select amount from qb_orders")).toEqual([{ amount: 10 }])
    const explicit = Query.select({ amount: local.amount }).pipe(Query.from(local))
    expect(yield* Pg.Bulk.upsert(orders, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(explicit), 0) }
    })).toEqual([{ amount: 999 }])
  }))))

test("a class with an explicit schema cannot write to the unqualified table", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    class Events extends Table.Class<Events, "qb_scope_absent", "qb_scope_events">("qb_scope_events", "qb_scope_absent")({
      id: Column.int().pipe(Column.primaryKey), amount: Column.int()
    }) {}
    yield* sql.unsafe("create temporary table qb_scope_events (id int primary key, amount int) on commit drop")
    const failure = yield* Effect.flip(Pg.Bulk.insert(Events, [{ id: 1, amount: 99 }]))
    expect(failure).toMatchObject({ code: "42P01" })
    expect(yield* sql.unsafe("select * from qb_scope_events")).toEqual([])
  }))))

test("conflict subqueries inherit renderer casing independently of the write target", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const target = Casing.make("snake_case").table("QbOrders", {
      orderId: Column.int().pipe(Column.primaryKey), totalAmount: Column.int()
    })
    const archive = Table.make("QbArchive", { sourceId: Column.int(), sourceAmount: Column.int() })
    const lookup = Query.select({ amount: archive.sourceAmount }).pipe(
      Query.from(archive), Query.where(Query.eq(archive.sourceId, Query.excluded(target.orderId))))
    const update = { totalAmount: Query.coalesce(Query.scalar(lookup), 0) }
    const row = { orderId: 1, totalAmount: 22 }
    yield* sql.unsafe("create temporary table qb_orders (order_id int primary key, total_amount int) on commit drop")
    yield* sql.unsafe('create temporary table "QbArchive" ("sourceId" int, "sourceAmount" int) on commit drop')
    yield* sql.unsafe("create temporary table qb_archive (source_id int, source_amount int) on commit drop")
    yield* sql.unsafe('insert into "QbArchive" values (1, 42)')
    yield* sql.unsafe("insert into qb_archive values (1, 999)")
    yield* Pg.Bulk.insert(target, [row])
    expect(yield* Pg.Bulk.upsert(target, [row], {
      target: "orderId", update, returning: { amount: target.totalAmount }
    })).toEqual([{ amount: 42 }])
    const plan = Query.upsert(target, row, "orderId", update)
    const rendered = Pg.Renderer.make().pipe(Casing.withCasing("snake_case")).render(plan)
    yield* sql.unsafe(rendered.sql, rendered.params)
    expect(yield* sql.unsafe("select total_amount from qb_orders")).toEqual([{ total_amount: 999 }])
  }))))

test("two different physical tables can share a logical name without redirecting a conflict update", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
    const orders = Casing.make("snake_case").table("QbOrders", fields)
    const archive = Table.make("QbOrders", fields)
    yield* sql.unsafe("create temporary table qb_orders (id int primary key, amount int) on commit drop")
    yield* sql.unsafe('create temporary table "QbOrders" (id int primary key, amount int) on commit drop')
    yield* sql.unsafe('insert into "QbOrders" values (1, 999)')
    yield* Pg.Bulk.insert(orders, [{ id: 1, amount: 10 }])
    const rows = [{ id: 1, amount: 22 }]
    const key = { target: "id", returning: { amount: orders.amount } } as const
    const selected = Query.select({ amount: orders.amount })
    const visible = selected.pipe(Query.from(Table.alias(archive, "older")))
    expect(yield* Pg.Bulk.upsert(orders, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(visible), 0) }
    })).toEqual([{ amount: 10 }])

    const hidden = selected.pipe(Query.from(archive))
    const failure = yield* Effect.flip(Pg.Bulk.upsert(orders, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(hidden), 0) }
    }))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    expect(yield* sql.unsafe("select amount from qb_orders")).toEqual([{ amount: 10 }])
    const explicit = Query.select({ amount: archive.amount }).pipe(Query.from(archive))
    expect(yield* Pg.Bulk.upsert(orders, rows, {
      ...key, update: { amount: Query.coalesce(Query.scalar(explicit), 0) }
    })).toEqual([{ amount: 999 }])
  }))))

test("a physical insert target named excluded remains distinct from the incoming row", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
    const target = Table.make("excluded", fields)
    const cased = Casing.make("snake_case").table("Excluded", fields)
    yield* sql.unsafe("create temporary table excluded (id int primary key, amount int) on commit drop")
    yield* Pg.Bulk.insert(target, [{ id: 1, amount: 10 }])
    const incoming = Query.excluded(target.amount)
    expect(yield* Pg.Bulk.upsert(target, [{ id: 1, amount: 17 }], {
      target: "id",
      update: { amount: Query.case().when(Query.gt(incoming, target.amount), incoming).else(target.amount) },
      returning: { amount: target.amount }
    })).toEqual([{ amount: 17 }])

    const next = Query.excluded(cased.amount)
    const apply = (amount: number) => Query.insert(cased, { id: 1, amount }).pipe(
      Pg.Query.onConflict("id", { update: { amount: next }, where: Query.gt(next, cased.amount) }),
      Query.returning({ amount: cased.amount })
    )
    const db = Pg.Executor.make()
    expect(yield* db.execute(apply(12))).toEqual([])
    expect(yield* db.execute(apply(22))).toEqual([{ amount: 22 }])
  }))))

test("repeated unique index keys supply one conflict column", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const base = Table.make("qb_repeated", { id: Column.int(), amount: Column.int() })
    const target = base.pipe(Index.make((t: typeof base) => t.id).pipe(
      Pg.Index.uniqueIndex, Pg.Index.keys(t => [{ column: t.amount }, { column: t.amount, order: "desc" }])
    ))
    yield* sql.unsafe("create temporary table qb_repeated (id int, amount int) on commit drop")
    yield* sql.unsafe("create unique index on qb_repeated (amount, amount desc)")
    yield* Pg.Bulk.insert(target, [{ id: 1, amount: 10 }])
    const update = { id: Query.excluded(target.id) }
    yield* Pg.Executor.make().execute(Query.upsert(target, { id: 2, amount: 10 }, "amount", update))
    expect(yield* sql.unsafe("select * from qb_repeated")).toEqual([{ id: 2, amount: 10 }])
    expect(yield* Pg.Bulk.upsert(target, [{ id: 3, amount: 10 }], {
      target: "amount", update, returning: { id: target.id }
    })).toEqual([{ id: 3 }])
  }))))

test("class tables use the same schema and physical alias in conflict updates, reads and returning", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const fields = { id: Column.int().pipe(Column.primaryKey), amount: Column.int() }
    class Entries extends Table.Class<Entries, "public", "excluded">("excluded")(fields) {}
    class Named extends Table.Class<Named, "public", "excluded">("excluded", "public")(fields) {}
    class Cased extends Table.Class<Cased, "public", "Excluded">("Excluded")(fields) {}
    yield* sql.unsafe("create temporary table excluded (id int primary key, amount int) on commit drop")
    const db = Pg.Executor.make()
    const returning = { amount: Entries.amount }
    expect(yield* db.execute(Query.insert(Entries, { id: 1, amount: 10 }).pipe(
      Query.returning(returning)
    ))).toEqual([{ amount: 10 }])
    expect(yield* Pg.Bulk.upsert(Entries, [{ id: 1, amount: 22 }], {
      target: "id", update: { amount: Query.excluded(Entries.amount) }, returning
    })).toEqual([{ amount: 22 }])
    expect(yield* Pg.Bulk.upsert(Named, [{ id: 1, amount: 24 }], {
      target: "id", update: { amount: Query.excluded(Named.amount) }, returning: { amount: Named.amount }
    })).toEqual([{ amount: 24 }])
    const plan = Query.upsert(Cased, { id: 1, amount: 26 }, "id", { amount: Query.excluded(Cased.amount) })
      .pipe(Query.returning({ amount: Cased.amount }))
    const rendered = Pg.Renderer.make().pipe(Casing.withCasing("snake_case")).render(plan)
    expect(yield* sql.unsafe(rendered.sql, rendered.params)).toEqual([{ amount: 26 }])
    expect(yield* db.execute(Query.select(returning).pipe(Query.from(Entries)))).toEqual([{ amount: 26 }])
  }))))

test("class writes use bound columns even when field names overlap constructor properties", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    class Books extends Table.Class<Books, "public", "qb_class_fields">("qb_class_fields")({
      id: Column.int().pipe(Column.primaryKey), name: Column.text(), length: Column.int()
    }) {}
    yield* sql.unsafe("create temporary table qb_class_fields (id int primary key, name text, length int) on commit drop")
    const db = Pg.Executor.make()
    const returning = { name: Books.columns.name, length: Books.columns.length }
    const update = { name: Query.excluded(Books.columns.name), length: Query.excluded(Books.columns.length) }
    const row = { id: 1, name: "book", length: 32 }
    yield* db.execute(Query.insert(Books, row))
    const next = { id: 1, name: "chapter", length: 7 }
    expect(yield* Pg.Bulk.upsert(Books, [next], { target: "id", update, returning }))
      .toEqual([{ name: "chapter", length: 7 }])
    yield* db.execute(Query.update(Books, { name: "volume" }).pipe(Query.where(Query.eq(Books.id, 1))))
    const insert = Query.insert(Books).pipe(Query.from(Query.unnest({
      id: [2], name: ["appendix"], length: [2]
    }, "books")))
    yield* db.execute(insert)
    expect(yield* db.execute(Query.select(returning).pipe(Query.from(Books), Query.orderBy(Books.id))))
      .toEqual([{ name: "volume", length: 7 }, { name: "appendix", length: 2 }])
  }))))

test("VALUES and UNNEST retain non-enumerable fields and snapshot inherited getters once", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    class Things extends Table.Class<Things>("qb_hidden")({
      id: Column.int().pipe(Column.primaryKey), label: Column.text().pipe(Column.default(Query.literal("default")))
    }) {}
    const target = Table.make("qb_hidden", Things[Table.TypeId].fields)
    const db = Pg.Executor.make()
    yield* sql.unsafe("create temporary table qb_hidden (id int primary key, label text default 'default') on commit drop")
    yield* db.execute(Query.insert(Things, { id: 1, label: "old" }))
    const row = Object.defineProperty({ id: 1, label: "first" }, "label", { enumerable: false })
    const arrays = Object.defineProperty({ id: [1], label: ["second"] } as const, "label", { enumerable: false })
    const action = Query.onConflict("id", { update: { label: Query.excluded(target.label) } })
    const returning = Query.returning({ label: target.label })
    const viaRows = Query.insert(target).pipe(Query.from(Query.values([row])), action, returning)
    const viaArrays = Query.insert(target).pipe(Query.from(Query.unnest(arrays, "batch")), action, returning)
    row.label = "changed"
    expect(yield* db.execute(viaRows)).toEqual([{ label: "first" }])
    expect(yield* db.execute(viaArrays)).toEqual([{ label: "second" }])
    let reads = 0
    const accessor = Object.create({ get label() { return "read" + ++reads } }) as { id: number, label: string }
    accessor.id = 1
    const plan = Query.insert(target).pipe(Query.from(Query.values([accessor])), action, returning)
    expect(yield* db.execute(plan)).toEqual([{ label: "read1" }])
    expect(yield* db.execute(plan)).toEqual([{ label: "read1" }])
    expect(reads).toBe(1)
    expect(yield* db.execute(Query.select({ label: Things.label }).pipe(Query.from(Things)))).toEqual([{ label: "read1" }])
  }))))

test("a hidden source key cannot fall back to DEFAULT and hidden returning fields survive splits", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const books = Table.make("qb_hidden", {
      id: Column.int().pipe(Column.primaryKey), label: Column.text().pipe(Column.default(Query.literal("default")))
    })
    yield* sql.unsafe("create temporary table qb_hidden (id int primary key, label text default 'default') on commit drop")
    const hidden = new Proxy({ id: 1, label: "proxy" }, { ownKeys: () => ["id"] })
    const arrays = new Proxy({ id: [1], label: ["proxy"] } as const, { ownKeys: () => ["id"] })
    const insert = Query.insert(books)
    yield* Pg.Bulk.insert(books, [hidden])
    expect(() => insert.pipe(Query.from(Query.values([hidden])))).toThrow(/expose column 'label'/)
    expect(() => insert.pipe(Query.from(Query.unnest(arrays, "batch")))).toThrow(/expose column 'label'/)
    expect(yield* sql.unsafe("select * from qb_hidden")).toEqual([{ id: 1, label: "proxy" }])

    const inherited = Object.assign(Object.create({ label: "parent" }), { id: 2 }) as { id: number, label: string }
    const details = Object.defineProperty({ label: books.label }, "label", { enumerable: false })
    const returning = Object.defineProperty({ id: books.id, details }, "details", { enumerable: false })
    const plan = insert.pipe(Query.from(Query.values([inherited])), Query.returning(returning))
    expect(yield* Pg.Executor.make().execute(plan)).toEqual([{ id: 2, details: { label: "parent" } }])
    expect(yield* Pg.Bulk.insert(books, [{ id: 3, label: "a" }, { id: 4, label: "b" }], {
      returning, maxParameters: 2
    })).toEqual([{ id: 3, details: { label: "a" } }, { id: 4, details: { label: "b" } }])
  }))))

test("omitted fields and supplied values named like object methods remain distinct", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe(`create temporary table qb_methods (id int, "toString" text default 'default') on commit drop`)
    const table = Table.make("qb_methods", {
      id: Column.int(), toString: Column.text().pipe(Column.default(Query.literal("default")))
    })
    const insert = Query.insert(table)
    const db = Pg.Executor.make()
    const hidden = <Row extends object>(row: Row) => new Proxy(row, {
      ownKeys: () => ["id"],
      getOwnPropertyDescriptor: (target, key) => key === "id" ? Reflect.getOwnPropertyDescriptor(target, key) : undefined
    })
    const row = hidden({ id: 1, toString: "real" })
    const cols = hidden({ id: [2], toString: ["real"] } as const)
    expect(() => insert.pipe(Query.from(Query.values([row])))).toThrow(/expose column 'toString'/)
    expect(() => insert.pipe(Query.from(Query.unnest(cols, "batch")))).toThrow(/expose column 'toString'/)
    yield* db.execute(insert.pipe(Query.from(Query.values([{ id: 3 }]))))
    yield* db.execute(insert.pipe(Query.from(Query.unnest({ id: [4] }, "batch"))))
    yield* Pg.Bulk.insert(table, [row, { id: 2 }])
    yield* Stream.make({ id: 5 }).pipe(Stream.run(Pg.Bulk.insertSink(table)))
    const failure = yield* Stream.make(unsafeNever({ id: 6, toString: () => "wrong" })).pipe(
      Stream.run(Pg.Bulk.insertSink(table)), Effect.flip)
    expect(failure).toMatchObject({ _tag: "BulkBatchError", cause: { reason: "invalid-row" } })
    expect(yield* sql.unsafe("select * from qb_methods order by id")).toEqual([
      { id: 1, toString: "real" }, { id: 2, toString: "default" }, { id: 3, toString: "default" },
      { id: 4, toString: "default" }, { id: 5, toString: "default" }
    ])
  }))))

test("record classes work across VALUES, UNNEST, bulk inserts and RETURNING", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create temporary table qb_books (id int, name text) on commit drop")
    const books = Table.make("qb_books", { id: Column.int(), name: Column.text() })
    class Row {
      constructor(readonly id: number) {}
      get name() { return "book" + this.id }
    }
    class Columns {
      readonly id = [2] as const
      get name() { return ["book2"] as const }
    }
    class Fields {
      readonly id = books.id
      get name() { return books.name }
    }
    const plan = Query.insert(books)
    const fields = new Fields()
    const db = Pg.Executor.make()
    const fromRows = plan.pipe(Query.from(Query.values([new Row(1)])), Query.returning(fields))
    const fromArrays = plan.pipe(Query.from(Query.unnest(new Columns(), "batch")), Query.returning(fields))
    expect(yield* db.execute(fromRows)).toEqual([{ id: 1, name: "book1" }])
    expect(yield* db.execute(fromArrays)).toEqual([{ id: 2, name: "book2" }])
    expect(yield* Pg.Bulk.insert(books, [new Row(3)], { returning: fields })).toEqual([{ id: 3, name: "book3" }])
    const hidden = Object.defineProperty({ name: books.name }, "name", { enumerable: false })
    const optional = Selection.optional(books.id, hidden)
    expect(yield* Pg.Bulk.insert(books, [new Row(4)], { returning: { optional, hidden } })).toEqual([
      { optional: { name: "book4" }, hidden: { name: "book4" } }
    ])
  }))))

test("conflict actions read inherited values and reject generated assignments", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const totals = Table.make("qb_named_totals", {
      id: Column.int().pipe(Column.primaryKey),
      amount: Column.int(),
      calculated: Column.int().pipe(Column.generated(Query.literal(1)))
    })
    yield* sql.unsafe("create temporary table qb_named_totals (id int primary key, amount int, calculated int generated always as (1) stored) on commit drop")
    const initial = { id: 1, amount: 8 }
    class Adjustment { get amount() { return 10 } }
    class GeneratedAdjustment extends Adjustment { get calculated() { return 20 } }
    yield* Pg.Bulk.insert(totals, [initial])
    yield* Pg.Bulk.upsert(totals, [initial], { target: "id", update: new Adjustment() })
    const invalid: Adjustment = new GeneratedAdjustment()
    const failure = yield* Effect.flip(Pg.Bulk.upsert(totals, [initial], { target: "id", update: invalid }))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    expect(() => Query.upsert(totals, initial, "id", invalid)).toThrow(/generated column/)
    expect(() => Query.insert(totals, initial).pipe(Query.onConflict("id", { update: invalid }))).toThrow(/generated column/)
    expect(yield* sql.unsafe("select * from qb_named_totals")).toEqual([{ id: 1, amount: 10, calculated: 1 }])
  }))))

test("derived sources expose only the columns emitted under their alias", () =>
  runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const db = Pg.Executor.make()
    const target = Table.make("qb_derived_items", { id: Column.int().pipe(Column.primaryKey), amount: Column.int() })
    yield* sql.unsafe("create temporary table qb_derived_items (id int primary key, amount int) on commit drop")
    yield* Pg.Bulk.insert(target, [{ id: 1, amount: 1 }])
    const ids = Query.select({ id: Query.literal(1) }).pipe(Query.as("incoming"))
    const full = Query.select({ id: Query.literal(1), amount: Query.literal(42) }).pipe(Query.as("incoming"))
    const nested = Query.select({ detail: { amount: Query.literal(42) } }).pipe(Query.with("incoming"))
    const wrong = Query.merge(target, ids, Query.eq(target.id, ids.id), {
      whenMatched: { update: { amount: full.amount } }
    })
    const render = Pg.Renderer.make().render
    expect(() => render(unsafeNever(wrong))).toThrow(/does not belong to the bound table/)
    const text = Query.select({ id: Query.literal(1), amount: Query.literal("bad") }).pipe(Query.as("incoming"))
    const mismatched = Query.merge(target, text, Query.eq(target.id, text.id), {
      whenMatched: { update: { amount: full.amount } }
    })
    expect(() => render(unsafeNever(mismatched))).toThrow(/does not belong to the bound table/)
    // TypeScript cannot distinguish two identically typed projections. Even
    // in that case a local alias must not silently capture the outer value.
    const duplicate = Query.select({ id: Query.literal(1), amount: Query.literal(42) }).pipe(Query.as("incoming"))
    const query = Query.select({ amount: full.amount })
    expect(() => render(query.pipe(Query.from(duplicate)))).toThrow(/does not belong to the bound table/)
    const wrongBinding: typeof duplicate = unsafeNever(
      Query.select({ id: Query.literal(1), amount: Query.literal(999) }).pipe(Query.as("incoming"))
    )
    const shadowed = Query.merge(target, full, Query.eq(target.id, full.id), {
      whenMatched: { update: { amount: Query.coalesce(Query.scalar(query.pipe(Query.from(wrongBinding))), 0) } }
    })
    expect(() => render(shadowed)).toThrow(/does not belong to the bound table/)
    const absent: typeof ids.id = unsafeNever(full.amount)
    const invalid = Query.select({ amount: absent }).pipe(Query.from(ids))
    const failure = yield* Effect.flip(Pg.Bulk.insert(target, [{ id: 2, amount: 1 }], {
      returning: { amount: Query.scalar(invalid) }
    }))
    expect(failure).toMatchObject({ _tag: "BulkInsertError", reason: "invalid-row" })
    const separate = Query.select({ amount: Query.literal(999) }).pipe(Query.as("inner_amount"))
    yield* db.execute(Query.merge(target, full, Query.eq(target.id, full.id), {
      whenMatched: { update: { amount: Query.coalesce(Query.scalar(query.pipe(Query.from(separate))), 0) } }
    }))
    expect(yield* sql.unsafe("select id, amount from qb_derived_items")).toEqual([{ id: 1, amount: 42 }])
    expect(yield* db.execute(Query.select({ amount: nested.detail.amount }).pipe(Query.from(nested)))).toEqual([{ amount: 42 }])
  }))))
