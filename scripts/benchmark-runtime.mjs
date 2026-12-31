// bun run bench:runtime [postgres|mysql|sqlite] [workload-regexp]
// Measure the built Node package in microseconds per operation. The first two
// samples warm up V8. Compare the same script and Node version in alternating
// processes. Decode and bulk operations each process 64 rows per iteration.
import assert from "node:assert/strict"
import { Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import * as Schema from "effect/Schema"
import * as Effect from "effect/Effect"
import { SqliteClient } from "@effect/sql-sqlite-node"

const users = Table.make("users", {
  id: Column.int().pipe(Column.primaryKey),
  name: Column.text(),
  active: Column.boolean()
})
const posts = Table.make("posts", {
  id: Column.int(),
  author: Column.int(),
  title: Column.text(),
  data: Column.json(Schema.Struct({ count: Schema.NumberFromString, tags: Schema.Array(Schema.String) }))
})
const read = id => Query.select({ id: users.id, name: users.name, active: users.active }).pipe(
  Query.from(users), Query.where(Query.eq(users.id, id))
)
const join = author => Query.select({
  id: users.id, name: users.name, post: { id: posts.id, title: posts.title }
}).pipe(
  Query.from(users), Query.leftJoin(posts, Query.eq(users.id, posts.author)),
  Query.where(Query.gt(users.id, author)), Query.orderBy(users.id), Query.limit(20)
)
// Change columns, predicates, and ordering while constructing a new plan each time.
const mixed = i => {
  switch (i % 4) {
    case 0: return read(i)
    case 1: return Query.select({ user: { id: users.id }, label: users.name }).pipe(
      Query.from(users), Query.where(Query.and(Query.between(users.id, i, i + 5), users.active)),
      Query.orderBy(users.name, "desc"), Query.limit(10), Query.offset(i)
    )
    case 2: return join(i)
    default: return Query.select({ title: posts.title }).pipe(
      Query.from(posts), Query.where(Query.in(posts.author, i, i + 1)), Query.orderBy(posts.id)
    )
  }
}
const statement = Statement.make({ id: users.id }, ({ id }) => read(id))
const rows = Array.from({ length: 64 }, (_, id) => ({ id, name: "user-" + id, active: id % 2 === 0 }))
const nested = rows.map(({ id, name }) => ({ id, name, post__id: id * 2, post__title: "post-" + id }))
const batch = Query.values(rows)

const filter = new RegExp(process.argv[3] ?? "")
function report(dialect, name, iterations, times) {
  const samples = times.slice(2).sort((a, b) => a - b)
  console.log(JSON.stringify({ dialect, name, iterations, medianUs: samples[3], samples }))
}

function measure(dialect, name, iterations, run, setup) {
  if (!filter.test(name)) return
  function sample() {
    setup?.()
    let total = 0
    const start = performance.now()
    for (let i = 0; i < iterations; i++) total += run(i)
    const elapsed = performance.now() - start
    assert.ok(Number.isFinite(total) && total > 0)
    return elapsed * 1000 / iterations
  }
  report(dialect, name, iterations, Array.from({ length: 9 }, sample))
}

for (const { Compiler, Renderer, Executor } of [Pg, My, Sq]) {
  const { dialect, render } = Renderer.make()
  if (process.argv[2] && dialect !== process.argv[2]) continue
  const bench = measure.bind(null, dialect)
  const plan = read(42)
  const fixed = Compiler.compile(Query.select({ id: users.id, name: users.name, active: users.active }).pipe(Query.from(users))).bind()
  const joined = Compiler.compile(join(-1)).bind()
  const prepared = Compiler.compile(statement)
  const json = Compiler.compile(Query.select({ data: posts.data }).pipe(Query.from(posts))).bind()
  const payloads = rows.map(({ id }) => {
    const data = { count: String(id), tags: ["one", "two"] }
    return { data: dialect === "sqlite" ? JSON.stringify(data) : data }
  })
  assert.deepEqual(render(plan).params, [42])
  assert.equal(render(Query.insert(users).pipe(Query.from(batch))).params.length, rows.length * (dialect === "sqlite" ? 3 : 2))
  assert.deepEqual(prepared.bind({ id: 43 }).params, [43])
  assert.deepEqual(fixed.projection.decodeRows(fixed, rows), rows)
  assert.deepEqual(joined.projection.decode(joined, nested[1]).post, { id: 2, title: "post-1" })
  assert.deepEqual(json.projection.decode(json, payloads[1]).data, { count: 1, tags: ["one", "two"] })

  // Keep each fresh plan observable. Rendering includes construction and
  // compilation includes construction, rendering, decoder setup and binding.
  let built
  bench("build", 10000, i => {
    built = read(i)
    return 1
  })
  if (built) assert.deepEqual(render(built).params, [9999])
  let builtJoin
  bench("build-join", 6000, i => {
    builtJoin = join(i)
    return 1
  })
  if (builtJoin) assert.deepEqual(render(builtJoin).params, [5999, 20])
  bench("render", 12000, i => render(read(i)).sql.length)
  // Exclude construction while guaranteeing a first render for every plan.
  const count = 4000
  let plans
  bench("render-only", count, i => render(plans[i]).sql.length, () => {
    plans = Array.from({ length: count }, (_, i) => read(i))
  })
  bench("render-only-join", count, i => render(plans[i]).sql.length, () => {
    plans = Array.from({ length: count }, (_, i) => join(i))
  })
  bench("render-mixed", 8000, i => {
    const query = render(mixed(i))
    assert.equal(query.params[0], i)
    return query.sql.length
  })
  bench("repeat-render", 100000, () => render(plan).sql.length)
  bench("render-join", 6000, i => render(join(i)).sql.length)
  const sameJoin = join(-1)
  bench("repeat-join", 50000, () => render(sameJoin).sql.length)
  bench("repeat-analyze", 200000, () => Query.analyze(plan).parameters)
  bench("compile", 2000, i => Compiler.compile(read(i)).bind().params[0])
  // Every prebuilt plan is compiled and bound exactly once.
  const compilationCount = 1500
  for (const [name, make] of [["compile-only", read], ["compile-only-join", join]]) {
    bench(name, compilationCount, i => Compiler.compile(plans[i]).bind().params[0], () => {
      plans = Array.from({ length: compilationCount }, (_, i) => make(i))
    })
  }
  bench("compile-mixed", 1500, i => Compiler.compile(mixed(i)).bind().params[0])
  bench("compile-insert", 1500, i => Compiler.compile(Query.insert(users, { id: i, name: "Ada", active: true })).bind().params[0])
  bench("compile-update", 1500, i => Compiler.compile(
    Query.update(users, { name: "Jane" }).pipe(Query.where(Query.eq(users.id, i)))
  ).bind().params[1])
  bench("compile-update-many", 1500, i => Compiler.compile(
    Query.update(users, { name: "user-" + i, active: i % 2 === 0 }).pipe(Query.where(Query.eq(users.id, i)))
  ).bind().params.at(-1))
  if (dialect !== "mysql") {
    bench("compile-update-returning", 1500, i => Compiler.compile(
      Query.update(users, { name: "user-" + i }).pipe(
        Query.where(Query.eq(users.id, i)), Query.returning({ id: users.id, name: users.name })
      )
    ).bind().params[1])
  }
  bench("first-row", 1000, i => {
    const row = rows[i % rows.length]
    const bound = Compiler.compile(read(row.id)).bind()
    return bound.projection.decode(bound, row).id
  })
  bench("join", 1000, i => Compiler.compile(join(i)).bind().sql.length)
  bench("joined-row", 1000, i => {
    const row = nested[i % nested.length]
    const bound = Compiler.compile(join(row.id - 1)).bind()
    return bound.projection.decode(bound, row).post.id
  })
  bench("insert", 5000, i => render(Query.insert(users, rows[i % rows.length])).params.length)
  bench("update", 5000, i => render(Query.update(users, { active: true }).pipe(Query.where(Query.eq(users.id, i)))).params.length)
  bench("bulk", 250, () => render(Query.insert(users).pipe(Query.from(batch))).params.length)
  bench("bind", 50000, i => prepared.bind({ id: i }).params[0])
  // Isolate the executor, binding and decoding from database round trips.
  // Rotate the input on every call and consume the decoded result in one fiber.
  if (filter.test("prepared-driver")) {
    const db = Executor.make({ driver: Executor.driver(query => Effect.succeed([rows[query.params[0]]])) })
    const byId = db.prepare(statement)
    const iterations = 16384
    const samples = Effect.runSync(Effect.gen(function*() {
      const times = []
      for (let sample = 0; sample < 9; sample++) {
        let total = 0
        const start = performance.now()
        for (let i = 0; i < iterations; i++) {
          const result = yield* byId.execute({ id: i % rows.length })
          total += result[0].id
        }
        times.push((performance.now() - start) * 1000 / iterations)
        assert.equal(total, iterations * (rows.length - 1) / 2)
      }
      return times
    }))
    report(dialect, "prepared-driver", iterations, samples)
  }
  bench("decode", 2000, () => fixed.projection.decodeRows(fixed, rows)[42].id)
  bench("nested", 1000, () => joined.projection.decodeRows(joined, nested)[42].post.id)
  bench("json", 500, () => json.projection.decodeRows(json, payloads)[42].data.count)
}

// Exercise the complete public path with an in-memory database and a single connection.
if ((!process.argv[2] || process.argv[2] === "sqlite") && ["execute", "prepared", "scan"].some(name => filter.test(name))) {
  await Effect.runPromise(Effect.gen(function*() {
    const db = Sq.Executor.make()
    yield* db.execute(Query.createTable(users))
    yield* db.execute(Query.insert(users).pipe(Query.from(batch)))
    const prepared = db.prepare(statement)
    const scan = Query.select({ id: users.id, name: users.name, active: users.active }).pipe(
      Query.from(users), Query.orderBy(users.id)
    )
    assert.deepEqual(yield* db.execute(scan), rows)
    for (const [name, run] of [
      ["execute", id => db.execute(read(id))],
      ["prepared", id => prepared.execute({ id })],
      ["scan", () => db.execute(scan)]
    ]) {
      if (!filter.test(name)) continue
      const iterations = 1024
      const samples = []
      for (let sample = 0; sample < 9; sample++) {
        let total = 0
        const start = performance.now()
        for (let i = 0; i < iterations; i++) {
          const result = yield* run(i % rows.length)
          total += result.at(-1).id
        }
        samples.push((performance.now() - start) * 1000 / iterations)
        assert.equal(total, iterations * (rows.length - 1) / (name === "scan" ? 1 : 2))
      }
      report("sqlite", name, iterations, samples)
    }
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))))
}
