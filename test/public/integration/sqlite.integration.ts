import { expect, test } from "bun:test"
import * as SqlClient from "effect/sql/SqlClient"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import { Cast, Column as C, Fragment, Json as J, Table, Type } from "#standard"
import { Function as F, Query as Q } from "#standard"
import { Executor, Function as SqFunction, Json as SqJson, Query as SqQuery, Renderer } from "#sqlite"
import {
  portableFunctionResults,
  portableScalarFunctions,
  portableWindowFunctions
} from "./portable-functions.ts"

const runSqlite = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.runPromise(Effect.provide(effect, SqliteClient.layer({
    filename: ":memory:",
    disableWAL: true
  })))

test("branches an author search without losing correlated filters or changing its base", async () => {
  const users = Table.make("predicate_users", {
    id: C.text().pipe(C.primaryKey),
    email: C.text()
  })
  const posts = Table.make("predicate_posts", {
    id: C.int().pipe(C.primaryKey),
    userId: C.text(),
    title: C.text()
  })
  const launchPosts = Q.select({ id: posts.id }).pipe(
    Q.from(posts),
    Q.where(Q.eq(posts.userId, users.id)),
    Q.where(Q.eq(posts.title, "launch"))
  )
  const authors = Q.select({ label: Q.literal("author"), email: users.email }).pipe(
    Q.from(users),
    Q.where(Q.exists(launchPosts)),
    Q.orderBy(users.email)
  )
  const allowedAuthors = authors.pipe(Q.where(Q.neq(users.email, "blocked@example.com")))
  const rendered = Renderer.make().render(allowedAuthors)

  expect(rendered.sql).toBe([
    'select ? as "label", "predicate_users"."email" as "email" from "predicate_users"',
    'where exists (select "predicate_posts"."id" as "id" from "predicate_posts"',
    'where ("predicate_posts"."userId" = "predicate_users"."id")',
    'and ("predicate_posts"."title" = ?))',
    'and ("predicate_users"."email" <> ?) order by "predicate_users"."email" asc'
  ].join(" "))
  expect(rendered.params).toEqual(["author", "launch", "blocked@example.com"])

  const seedUsers = Q.insert(users).pipe(Q.from(Q.values([
    { id: "alice", email: "alice@example.com" },
    { id: "bob", email: "bob@example.com" },
    { id: "blocked", email: "blocked@example.com" }
  ])))
  const seedPosts = Q.insert(posts).pipe(Q.from(Q.values([
    { id: 1, userId: "alice", title: "launch" },
    { id: 2, userId: "alice", title: "launch" },
    { id: 3, userId: "bob", title: "draft" },
    { id: 4, userId: "blocked", title: "launch" }
  ])))
  const executor = Executor.make()
  const rows = await runSqlite(executor.execute(Q.createTable(users)).pipe(
    Effect.andThen(executor.execute(Q.createTable(posts))),
    Effect.andThen(executor.execute(seedUsers)),
    Effect.andThen(executor.execute(seedPosts)),
    Effect.andThen(executor.execute(authors)),
    Effect.bindTo("all"),
    Effect.bind("allowed", () => executor.execute(allowedAuthors)),
    Effect.bind("allAgain", () => executor.execute(authors))
  ))

  // Two matching posts yield one author; another author's match must not include Bob.
  expect(rows.all).toEqual([
    { label: "author", email: "alice@example.com" },
    { label: "author", email: "blocked@example.com" }
  ])
  expect(rows.allowed).toEqual([{ label: "author", email: "alice@example.com" }])
  expect(rows.allAgain).toEqual(rows.all)
  expect(Renderer.make().render(authors).params).toEqual(["author", "launch"])
})

test("sqlite executes the portable standard function matrix", async () => {
  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()
    const scalars = yield* executor.execute(portableScalarFunctions).pipe(Executor.exactlyOne)
    const aggregates = yield* executor.execute(Q.select({
      total: SqFunction.sum(4),
      average: SqFunction.avg(4),
      integerTotal: SqFunction.sum(Cast.to(4, Type.int()))
    })).pipe(Executor.exactlyOne)
    const windows = yield* executor.execute(portableWindowFunctions).pipe(Executor.exactlyOne)
    return { scalars, aggregates, windows }
  }))

  expect(result).toEqual({
    ...portableFunctionResults,
    aggregates: { total: 4, average: 4, integerTotal: 4 }
  })
})

test("sqlite keeps its native empty-boundary window-frame semantics", async () => {
  const row = await runSqlite(Executor.make().execute(Q.select({
    first: SqFunction.firstValue(Q.literal(2), {
      orderBy: [{ value: Q.literal(1) }],
      frame: {
        unit: "rows",
        start: { preceding: 1 },
        end: { preceding: 1 }
      }
    })
  })).pipe(Executor.exactlyOne))

  expect(row.first).toBeNull()
})

test("sqlite executes expression, analytics, cardinality, prepared, and explain capabilities", async () => {
  const metrics = Table.make("capability_metrics", {
    id: C.int().pipe(C.primaryKey),
    groupName: C.text(),
    score: C.int()
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()
    yield* executor.execute(Q.createTable(metrics))
    yield* executor.execute(Q.insert(metrics, { id: 1, groupName: "a", score: 10 }))
    yield* executor.execute(Q.insert(metrics, { id: 2, groupName: "a", score: 20 }))
    yield* executor.execute(Q.insert(metrics, { id: 3, groupName: "a", score: 30 }))

    const spec = {
      partitionBy: [metrics.groupName],
      orderBy: [{ value: metrics.id, direction: "asc" }],
      frame: {
        unit: "rows",
        start: "unboundedPreceding",
        end: "currentRow"
      }
    } as const
    const offsetSpec = {
      partitionBy: spec.partitionBy,
      orderBy: spec.orderBy
    }
    const doubled = Fragment.expression({
      dbType: Type.real(),
      schema: Schema.Number,
      nullability: "never"
    })`${metrics.score} * ${Q.literal(2)}`
    const page = Q.select({
      id: metrics.id,
      doubled,
      previous: F.lag(metrics.score, { spec: offsetSpec, default: 0 }),
      runningTotal: SqFunction.over(SqFunction.sum(metrics.score), spec)
    }).pipe(
      Q.from(metrics),
      Q.where(Q.gt(metrics.id, 1)),
      Q.orderBy(metrics.id),
      Q.limit(2)
    )
    const prepared = executor.prepare(page)
    const rows = yield* prepared.execute
    const repeated = yield* prepared.execute
    const one = yield* executor.execute(
      Q.select({ id: metrics.id }).pipe(
        Q.from(metrics),
        Q.where(Q.eq(metrics.id, 2))
      )
    ).pipe(Executor.exactlyOne)
    const explain = yield* executor.explain(page)
    return { rows, repeated, one, explain }
  }))

  expect(result.rows).toEqual([
    { id: 2, doubled: 40, previous: 0, runningTotal: 20 },
    { id: 3, doubled: 60, previous: 20, runningTotal: 50 }
  ])
  expect(result.repeated).toEqual(result.rows)
  expect(result.one).toEqual({ id: 2 })
  expect(result.explain.length).toBeGreaterThan(0)
})

test("sqlite executor runs DDL, mutations, reads, and streams through the ambient Effect SQL client", async () => {
  const happenedAt = Schema.decodeUnknownSync(Schema.toType(C.datetime().schema))("2026-03-18T10:00:00")
  const events = Table.make("events", {
    id: C.text().pipe(C.primaryKey),
    happenedOn: C.date().pipe(C.schema(Schema.DateFromString)),
    happenedAt: C.datetime(),
    active: C.boolean(),
    // Accept raw decimal strings to exercise driver-boundary canonicalization.
    amount: C.number({ precision: 10, scale: 4 }).pipe(C.schema(Schema.String)),
    payload: C.json(Schema.Struct({
      visits: Schema.Number
    }))
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(events))
    yield* executor.execute(Q.insert(events, {
      id: "sqlite-1",
      happenedOn: new Date("2026-03-18T00:00:00.000Z"),
      happenedAt,
      active: true,
      amount: "0012.3400",
      payload: {
        visits: 42
      }
    }))

    const read = Q.select({
      id: events.id,
      happenedOn: events.happenedOn,
      happenedAt: events.happenedAt,
      active: events.active,
      amount: events.amount,
      payload: events.payload
    }).pipe(Q.from(events))

    const rows = yield* executor.execute(read)
    const streamed = yield* Stream.runCollect(executor.stream(read))
    return { rows, streamed }
  }))

  expect(result.rows).toEqual([
    {
      id: "sqlite-1",
      happenedOn: new Date("2026-03-18T00:00:00.000Z"),
      happenedAt,
      active: true,
      amount: "12.34",
      payload: {
        visits: 42
      }
    }
  ])
  expect(result.streamed).toEqual([...result.rows])
})

test("sqlite executor supports returning upserts, JSON1 queries, and savepoint rollback", async () => {
  const docs = Table.make("docs", {
    id: C.text().pipe(C.primaryKey),
    payload: C.json(Schema.Struct({
      profile: Schema.Struct({
        address: Schema.Struct({ city: Schema.String }),
        tags: Schema.Array(Schema.String)
      })
    })),
    note: C.text()
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(docs))

    const upsert = Q.insert(docs, {
      id: "doc-1",
      payload: {
        profile: {
          address: {
            city: "Paris"
          },
          tags: ["a", "b"]
        }
      },
      note: "first"
    }).pipe(
      Q.onConflict(["id"] as const, {
        update: {
          payload: Q.excluded(docs.payload),
          note: "updated"
        }
      }),
      Q.returning({
        id: docs.id,
        note: docs.note
      })
    )

    const inserted = yield* executor.execute(upsert)
    const updated = yield* executor.execute(upsert)

    const tags = docs.payload.pipe(J.key("profile"), J.key("tags"))
    const jsonRead = Q.select({
      city: docs.payload.pipe(J.key("profile"), J.key("address"), J.key("city"), J.text),
      tags: J.length(tags)
    }).pipe(Q.from(docs))

    const jsonRows = yield* executor.execute(jsonRead)

    yield* executor.execute(Q.savepoint("rollback_doc"))
    yield* executor.execute(Q.update(docs, {
      note: "rolled back"
    }).pipe(Q.where(Q.eq(docs.id, "doc-1"))))
    yield* executor.execute(Q.rollbackTo("rollback_doc"))
    yield* executor.execute(Q.releaseSavepoint("rollback_doc"))

    const afterRollback = yield* executor.execute(Q.select({
      note: docs.note
    }).pipe(Q.from(docs)))

    return {
      inserted,
      updated,
      jsonRows,
      afterRollback
    }
  }))

  expect(result.inserted).toEqual([
    {
      id: "doc-1",
      note: "first"
    }
  ])
  expect(result.updated).toEqual([
    {
      id: "doc-1",
      note: "updated"
    }
  ])
  expect(result.jsonRows).toEqual([
    {
      city: "Paris",
      tags: 2
    }
  ])
  expect(result.afterRollback).toEqual([
    {
      note: "updated"
    }
  ])
})

test("sqlite upserts execute against partial conflict targets", async () => {
  const users = Table.make("partial_conflict_users", {
    id: C.text().pipe(C.primaryKey),
    email: C.text().pipe(C.nullable),
    visits: C.int()
  }).pipe(Table.option({
    kind: "index",
    name: "partial_conflict_users_email_idx",
    columns: ["email"] as const,
    unique: true,
    predicate: Q.isNotNull(Q.column("email", Type.text()))
  }))

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()
    const sql = yield* SqlClient.SqlClient

    yield* executor.execute(Q.createTable(users))
    yield* sql.unsafe(
      "create unique index partial_conflict_users_email_idx on partial_conflict_users (email) where email is not null",
      []
    )
    yield* executor.execute(Q.insert(users, {
      id: "user-1",
      email: "alice@example.com",
      visits: 1
    }))
    yield* executor.execute(Q.insert(users, {
      id: "user-2",
      email: "alice@example.com",
      visits: 2
    }).pipe(
      SqQuery.onConflict({
        columns: ["email"] as const,
        where: Q.isNotNull(users.email)
      }, {
        update: {
          visits: Q.excluded(users.visits)
        }
      })
    ))

    return yield* executor.execute(Q.select({
      id: users.id,
      email: users.email,
      visits: users.visits
    }).pipe(Q.from(users)))
  }))

  expect(result).toEqual([
    {
      id: "user-1",
      email: "alice@example.com",
      visits: 2
    }
  ])
})

test("sqlite createTable renders literal defaults executable by SQLite", async () => {
  const users = Table.make("default_users", {
    id: C.text().pipe(C.primaryKey),
    name: C.text().pipe(C.default(Q.literal("guest"))),
    active: C.boolean().pipe(C.default(Q.literal(true)))
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.insert(users, {
      id: "user-1"
    }))

    return yield* executor.execute(Q.select({
      id: users.id,
      name: users.name,
      active: users.active
    }).pipe(Q.from(users)))
  }))

  expect(result).toEqual([
    {
      id: "user-1",
      name: "guest",
      active: true
    }
  ])
})

test("sqlite values and unnest sources execute as derived rows", async () => {
  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()
    const valuesSource = Q.values([
      { id: 1, label: null },
      { id: 2, label: "two" }
    ] as const).pipe(Q.as("seed"))
    const unnestSource = Q.unnest({
      id: [3, 4] as const,
      label: ["three", null] as const
    }, "seed_rows")

    const valuesRows = yield* executor.execute(Q.select({
      id: valuesSource.id,
      label: valuesSource.label
    }).pipe(Q.from(valuesSource)))
    const unnestRows = yield* executor.execute(Q.select({
      id: unnestSource.id,
      label: unnestSource.label
    }).pipe(Q.from(unnestSource)))

    return {
      valuesRows,
      unnestRows
    }
  }))

  expect(result.valuesRows).toEqual([
    { id: 1, label: null },
    { id: 2, label: "two" }
  ])
  expect(result.unnestRows).toEqual([
    { id: 3, label: "three" },
    { id: 4, label: null }
  ])
})

test("sqlite set operations execute as compound selects", async () => {
  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()
    const left = Q.select({
      id: Q.cast(Q.literal<number>(1), Type.int())
    })
    const right = Q.select({
      id: Q.cast(Q.literal<number>(2), Type.int())
    })

    return yield* executor.execute(Q.unionAll(left, right))
  }))

  expect(result).toEqual([
    { id: 1 },
    { id: 2 }
  ])
})

test("sqlite right and full joins execute against joined sources", async () => {
  const users = Table.make("join_users", {
    id: C.text().pipe(C.primaryKey),
    email: C.text()
  })
  const posts = Table.make("join_posts", {
    id: C.text().pipe(C.primaryKey),
    userId: C.text(),
    title: C.text()
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.createTable(posts))
    yield* executor.execute(Q.insert(users, {
      id: "user-1",
      email: "alice@example.com"
    }))
    yield* executor.execute(Q.insert(posts, {
      id: "post-1",
      userId: "missing-user",
      title: "orphan"
    }))

    const selectJoined = Q.select({
      userId: users.id,
      postId: posts.id
    }).pipe(Q.from(users))

    const rightRows = yield* executor.execute(selectJoined.pipe(
      Q.rightJoin(posts, Q.eq(users.id, posts.userId))
    ))
    const fullRows = yield* executor.execute(selectJoined.pipe(
      Q.fullJoin(posts, Q.eq(users.id, posts.userId))
    ))

    return {
      rightRows,
      fullRows: [...fullRows].sort((left, right) =>
        String(left.userId ?? "").localeCompare(String(right.userId ?? "")))
    }
  }))

  expect(result.rightRows).toEqual([
    {
      userId: null,
      postId: "post-1"
    }
  ])
  expect(result.fullRows).toEqual([
    {
      userId: null,
      postId: "post-1"
    },
    {
      userId: "user-1",
      postId: null
    }
  ])
})

test("sqlite update returning and update-from execute against joined sources", async () => {
  const users = Table.make("update_users", {
    id: C.text().pipe(C.primaryKey),
    email: C.text(),
    visits: C.int()
  })
  const increments = Table.make("visit_increments", {
    userId: C.text(),
    amount: C.int()
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.createTable(increments))
    yield* executor.execute(Q.insert(users, {
      id: "user-1",
      email: "alice@example.com",
      visits: 1
    }))
    yield* executor.execute(Q.insert(increments, {
      userId: "user-1",
      amount: 4
    }))

    return yield* executor.execute(Q.update(users, {
      visits: increments.amount
    }).pipe(
      Q.from(increments),
      Q.where(Q.eq(users.id, increments.userId)),
      Q.returning({
        id: users.id,
        visits: users.visits
      })
    ))
  }))

  expect(result).toEqual([
    {
      id: "user-1",
      visits: 4
    }
  ])
})

test("sqlite delete returning executes against deleted rows", async () => {
  const users = Table.make("delete_users", {
    id: C.text().pipe(C.primaryKey),
    email: C.text()
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.insert(users, {
      id: "user-1",
      email: "alice@example.com"
    }))

    return yield* executor.execute(Q.delete(users).pipe(
      Q.where(Q.eq(users.id, "user-1")),
      Q.returning({
        id: users.id,
        email: users.email
      })
    ))
  }))

  expect(result).toEqual([
    {
      id: "user-1",
      email: "alice@example.com"
    }
  ])
})

test("sqlite temporal helpers execute against SQLite built-ins", async () => {
  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    return yield* executor.execute(Q.select({
      currentDate: SqFunction.currentDate(),
      currentTime: SqFunction.currentTime(),
      currentTimestamp: SqFunction.currentTimestamp(),
      localTime: SqFunction.localTime(),
      localTimestamp: SqFunction.localTimestamp(),
      now: SqFunction.now()
    }))
  }))

  expect(result).toHaveLength(1)
  const row = result[0]!
  expect(row.currentDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(row.currentTime).toMatch(/^\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/)
  expect(row.currentTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/)
  expect(row.localTime).toMatch(/^\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/)
  expect(row.localTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/)
  expect(row.now).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/)
})

test("sqlite composed reads execute CTEs, derived aggregates, subqueries, windows, and pagination", async () => {
  const users = Table.make("composed_users", {
    id: C.text().pipe(C.primaryKey),
    email: C.text(),
    visits: C.int()
  })
  const posts = Table.make("composed_posts", {
    id: C.text().pipe(C.primaryKey),
    userId: C.text(),
    title: C.text().pipe(C.nullable)
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(users))
    yield* executor.execute(Q.createTable(posts))
    yield* executor.execute(Q.insert(users, {
      id: "user-1",
      email: "ALICE@example.com",
      visits: 5
    }))
    yield* executor.execute(Q.insert(users, {
      id: "user-2",
      email: "bob@example.com",
      visits: 2
    }))
    yield* executor.execute(Q.insert(users, {
      id: "user-3",
      email: "carol@example.net",
      visits: 0
    }))
    yield* executor.execute(Q.insert(posts, {
      id: "post-1",
      userId: "user-1",
      title: "Alpha"
    }))
    yield* executor.execute(Q.insert(posts, {
      id: "post-2",
      userId: "user-1",
      title: "Beta"
    }))
    yield* executor.execute(Q.insert(posts, {
      id: "post-3",
      userId: "user-2",
      title: null
    }))
    yield* executor.execute(Q.insert(posts, {
      id: "post-4",
      userId: "user-2",
      title: "Gamma"
    }))

    const activePosts = Q.select({
      userId: posts.userId,
      title: posts.title
    }).pipe(
      Q.from(posts),
      Q.where(Q.isNotNull(posts.title)),
      Q.with("active_posts")
    )

    const groupedWindows = yield* executor.execute(Q.select({
      userId: activePosts.userId,
      ranking: F.rowNumber({ orderBy: [{ value: activePosts.userId }] })
    }).pipe(
      Q.from(activePosts),
      Q.groupBy(activePosts.userId),
      Q.orderBy(activePosts.userId)
    ))
    expect(groupedWindows).toEqual<readonly { readonly userId: string; readonly ranking: string }[]>([
      { userId: "user-1", ranking: "1" },
      { userId: "user-2", ranking: "2" }
    ])

    const counts = Q.select({
      userId: activePosts.userId,
      postCount: F.count(activePosts.title),
      firstTitle: F.min(activePosts.title)
    }).pipe(
      Q.from(activePosts),
      Q.groupBy(activePosts.userId),
      Q.having(Q.gt(F.count(activePosts.title), 0)),
      Q.as("post_counts")
    )

    const latestTitle = Q.select({
      value: F.max(posts.title)
    }).pipe(
      Q.from(posts),
      Q.where(Q.eq(posts.userId, users.id))
    )

    const correlatedPosts = Q.select({
      value: posts.id
    }).pipe(
      Q.from(posts),
      Q.where(Q.eq(posts.userId, users.id)),
      Q.limit(1)
    )

    const usersWithPosts = Q.select({
      value: posts.userId
    }).pipe(
      Q.from(posts),
      Q.where(Q.isNotNull(posts.title))
    )

    return yield* executor.execute(Q.select({
      userId: users.id,
      emailLower: SqFunction.lower(users.email),
      label: Q.case()
        .when(Q.gt(users.visits, 3), "busy")
        .else("quiet"),
      postCount: counts.postCount,
      firstTitle: counts.firstTitle,
      activeTitle: activePosts.title,
      latestTitle: Q.scalar(latestTitle),
      hasPosts: Q.exists(correlatedPosts),
      inPublishedUsers: Q.inSubquery(users.id, usersWithPosts),
      titleRow: F.rowNumber({
        partitionBy: [users.id],
        orderBy: [{ value: activePosts.title, direction: "asc" }]
      }),
      titleRank: F.rank({
        partitionBy: [users.id],
        orderBy: [{ value: activePosts.title, direction: "asc" }]
      }),
      windowPostCount: F.over(F.count(activePosts.title), {
        partitionBy: [users.id]
      })
    }).pipe(
      Q.from(users),
      Q.innerJoin(counts, Q.eq(users.id, counts.userId)),
      Q.innerJoin(activePosts, Q.eq(users.id, activePosts.userId)),
      Q.where(Q.like(users.email, "%@example.com")),
      Q.orderBy(users.id),
      Q.orderBy(activePosts.title),
      Q.limit(3),
      Q.offset(0)
    ))
  }))

  // Compare driver values, not the nominal brands on bigint result types.
  expect(result).toEqual<unknown>([
    {
      userId: "user-1",
      emailLower: "alice@example.com",
      label: "busy",
      postCount: "2",
      firstTitle: "Alpha",
      activeTitle: "Alpha",
      latestTitle: "Beta",
      hasPosts: true,
      inPublishedUsers: true,
      titleRow: "1",
      titleRank: "1",
      windowPostCount: "2"
    },
    {
      userId: "user-1",
      emailLower: "alice@example.com",
      label: "busy",
      postCount: "2",
      firstTitle: "Alpha",
      activeTitle: "Beta",
      latestTitle: "Beta",
      hasPosts: true,
      inPublishedUsers: true,
      titleRow: "2",
      titleRank: "2",
      windowPostCount: "2"
    },
    {
      userId: "user-2",
      emailLower: "bob@example.com",
      label: "quiet",
      postCount: "1",
      firstTitle: "Gamma",
      activeTitle: "Gamma",
      latestTitle: "Gamma",
      hasPosts: true,
      inPublishedUsers: true,
      titleRow: "1",
      titleRank: "1",
      windowPostCount: "1"
    }
  ])
})

test("sqlite DDL constraints, generated columns, indexes, and drops execute", async () => {
  const orgs = Table.make("ddl_orgs", {
    id: C.text().pipe(C.primaryKey),
    slug: C.text().pipe(C.unique)
  })
  const memberships = Table.make("ddl_memberships", {
    id: C.text().pipe(C.primaryKey),
    orgId: C.text(),
    role: C.text(),
    normalizedRole: C.text().pipe(C.generated(SqFunction.lower(Q.column("role", Type.text()))))
  }).pipe(
    Table.foreignKey((table) => table.orgId, () => orgs.id)
  ).pipe(
    Table.unique((table) => [table.orgId, table.role])
  ).pipe(
    Table.check("ddl_memberships_role_not_empty", Q.neq(Q.column("role", Type.text()), ""))
  ).pipe(
    Table.index((table) => [table.role, table.orgId])
  )

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()
    const sql = yield* SqlClient.SqlClient

    yield* sql.unsafe("pragma foreign_keys = on", [])
    yield* executor.execute(Q.createTable(orgs))
    yield* executor.execute(Q.createTable(memberships))
    yield* executor.execute(Q.createIndex(memberships, ["role", "orgId"] as const, {
      ifNotExists: true
    }))
    yield* executor.execute(Q.insert(orgs, {
      id: "org-1",
      slug: "acme"
    }))
    yield* executor.execute(Q.insert(memberships, {
      id: "membership-1",
      orgId: "org-1",
      role: "Admin"
    }))

    const rows = yield* executor.execute(Q.select({
      id: memberships.id,
      orgId: memberships.orgId,
      role: memberships.role,
      normalizedRole: memberships.normalizedRole
    }).pipe(Q.from(memberships)))

    const createdIndexes = yield* sql.unsafe<{ readonly name: string }>(
      "select name from sqlite_master where type = 'index' and tbl_name = 'ddl_memberships' and name not like 'sqlite_autoindex%' order by name",
      []
    )

    yield* executor.execute(Q.dropIndex(memberships, ["role", "orgId"] as const, {
      ifExists: true
    }))
    yield* executor.execute(Q.dropTable(memberships, {
      ifExists: true
    }))
    yield* executor.execute(Q.dropTable(orgs, {
      ifExists: true
    }))

    const remaining = yield* sql.unsafe<{ readonly name: string }>(
      "select name from sqlite_master where type in ('table', 'index') and name in ('ddl_orgs', 'ddl_memberships', 'ddl_memberships_role_orgId_idx') order by name",
      []
    )

    return { rows, createdIndexes, remaining }
  }))

  expect(result.rows).toEqual([
    {
      id: "membership-1",
      orgId: "org-1",
      role: "Admin",
      normalizedRole: "admin"
    }
  ])
  expect(result.createdIndexes).toEqual([
    {
      name: "ddl_memberships_role_orgId_idx"
    }
  ])
  expect(result.remaining).toEqual([])
})

test("sqlite transaction statements commit and roll back through the executor", async () => {
  const auditLogs = Table.make("transaction_audit_logs", {
    id: C.text().pipe(C.primaryKey),
    note: C.text()
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(auditLogs))

    yield* executor.execute(Q.transaction())
    yield* executor.execute(Q.insert(auditLogs, {
      id: "committed",
      note: "kept"
    }))
    yield* executor.execute(Q.commit())

    yield* executor.execute(Q.transaction())
    yield* executor.execute(Q.insert(auditLogs, {
      id: "rolled-back",
      note: "removed"
    }))
    yield* executor.execute(Q.rollback())

    return yield* executor.execute(Q.select({
      id: auditLogs.id,
      note: auditLogs.note
    }).pipe(
      Q.from(auditLogs),
      Q.orderBy(auditLogs.id)
    ))
  }))

  expect(result).toEqual([
    {
      id: "committed",
      note: "kept"
    }
  ])
})

test("sqlite JSON1 mutation and construction helpers execute against stored JSON", async () => {
  const docs = Table.make("json_helper_docs", {
    id: C.text().pipe(C.primaryKey),
    payload: C.json(Schema.Struct({
      profile: Schema.Struct({
        address: Schema.Struct({ city: Schema.String }),
        tags: Schema.Array(Schema.String)
      }),
      note: Schema.NullOr(Schema.String)
    }))
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()
    const cityPath = docs.payload.pipe(J.key("profile"), J.key("address"), J.key("city"))
    const postcodePath = docs.payload.pipe(J.key("profile"), J.key("address"), J.key("postcode"))
    const metadataPath = docs.payload.pipe(J.key("metadata"))

    yield* executor.execute(Q.createTable(docs))
    yield* executor.execute(Q.insert(docs, {
      id: "json-helper-1",
      payload: {
        profile: {
          address: {
            city: "Paris"
          },
          tags: ["sqlite"]
        },
        note: null
      }
    }))

    return yield* executor.execute(Q.select({
      builtObject: J.buildObject({
        source: "sqlite",
        ok: true
      }),
      builtArray: J.buildArray("sqlite", 1, true),
      typeName: J.typeOf(docs.payload),
      keys: J.keys(docs.payload),
      hasProfile: J.hasKey(docs.payload, "profile"),
      hasAll: J.hasAllKeys(docs.payload, "profile", "note"),
      pathExists: cityPath.pipe(J.pathExists),
      city: cityPath.pipe(J.text),
      setPostcode: postcodePath.pipe(J.set("1000")),
      insertMetadata: metadataPath.pipe(J.insert({ imported: true })),
      deleteNote: docs.payload.note.pipe(J.delete),
      removeNote: docs.payload.note.pipe(J.remove),
      merged: SqJson.merge(docs.payload, {
        profile: {
          active: true
        }
      })
    }).pipe(Q.from(docs)))
  }))

  expect(result).toEqual([
    {
      builtObject: {
        source: "sqlite",
        ok: true
      },
      builtArray: ["sqlite", 1, true],
      typeName: "object",
      keys: ["profile", "note"],
      hasProfile: true,
      hasAll: true,
      pathExists: true,
      city: "Paris",
      setPostcode: {
        profile: {
          address: {
            city: "Paris",
            postcode: "1000"
          },
          tags: ["sqlite"]
        },
        note: null
      },
      insertMetadata: {
        profile: {
          address: {
            city: "Paris"
          },
          tags: ["sqlite"]
        },
        note: null,
        metadata: {
          imported: true
        }
      },
      deleteNote: {
        profile: {
          address: {
            city: "Paris"
          },
          tags: ["sqlite"]
        }
      },
      removeNote: {
        profile: {
          address: {
            city: "Paris"
          },
          tags: ["sqlite"]
        }
      },
      merged: {
        profile: { address: { city: "Paris" }, tags: ["sqlite"], active: true },
        note: null
      }
    }
  ])
})

test("sqlite JSON string scalars are stored as valid JSON text scalars", async () => {
  const docs = Table.make("json_string_docs", {
    id: C.text().pipe(C.primaryKey),
    payload: C.json(Schema.String)
  })

  const result = await runSqlite(Effect.gen(function*() {
    const executor = Executor.make()

    yield* executor.execute(Q.createTable(docs))
    yield* executor.execute(Q.insert(docs, {
      id: "json-string-1",
      payload: "42"
    }))

    const rows = yield* executor.execute(Q.select({
      payload: docs.payload
    }).pipe(Q.from(docs)))

    const sql = yield* SqlClient.SqlClient
    const raw = yield* sql.unsafe<{
      readonly raw: string
      readonly valid: number
      readonly typeName: string
    }>(
      "select payload as raw, json_valid(payload) as valid, json_type(payload) as typeName from json_string_docs",
      []
    )

    return {
      rows,
      raw
    }
  }))

  expect(result.rows).toEqual([
    {
      payload: "42"
    }
  ])
  expect(result.raw).toEqual([
    {
      raw: "\"42\"",
      valid: 1,
      typeName: "text"
    }
  ])
})

test("sqlite composes reusable JSON focuses into one database-side expression", async () => {
  const { focusQuery, focusInput, focusExpected, sparseFocusQuery, sparseInputs, sparseExpected } = await import("./json-focus.ts")
  const rows = await runSqlite(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe('create table focus_docs (payload text not null)')
    yield* sql.unsafe('insert into focus_docs values (?)', [JSON.stringify(focusInput)])
    const main = yield* Executor.make().execute(focusQuery)
      const sparse = []
      for (const input of sparseInputs) {
        yield* sql.unsafe('delete from focus_docs')
        yield* sql.unsafe('insert into focus_docs values (?)', [JSON.stringify(input)])
        sparse.push(...(yield* Executor.make().execute(sparseFocusQuery)))
      }
      return { main, sparse }
  }))
  expect(rows.main).toEqual<unknown>([{ payload: focusExpected }])
  expect(rows.sparse).toEqual<unknown>(sparseExpected("sqlite"))
})

test("sqlite keeps the incoming row separate from a case-insensitive excluded table name", async () => {
  for (const name of ["excluded", "Excluded"] as const) {
    const target = Table.make(name, { id: C.int().pipe(C.primaryKey), amount: C.int() })
    const rows = await runSqlite(Effect.gen(function*() {
      const db = Executor.make()
      yield* db.execute(Q.createTable(target))
      yield* db.execute(Q.insert(target, { id: 1, amount: 10 }))
      const incoming = Q.excluded(target.amount)
      return yield* db.execute(Q.upsert(target, { id: 1, amount: 22 }, "id", {
        amount: Q.case().when(Q.gt(incoming, target.amount), incoming).else(target.amount)
      }).pipe(Q.returning({ amount: target.amount })))
    }))
    expect(rows).toEqual([{ amount: 22 }])
  }
})

test("sqlite scalar subqueries inherit the incoming row in conflict SET and WHERE", async () => {
  const target = Table.make("qb_sqlite_nested_action", { id: C.int().pipe(C.primaryKey), amount: C.int() })
  const incoming = Q.excluded(target.amount)
  const nested = Q.coalesce(Q.scalar(Q.select({ amount: incoming })), 0)
  const update = { amount: nested }
  const returning = Q.returning({ amount: target.amount })
  const rows = await runSqlite(Effect.gen(function*() {
    const db = Executor.make()
    yield* db.execute(Q.createTable(target))
    yield* db.execute(Q.insert(target, { id: 1, amount: 1 }))
    const first = yield* db.execute(Q.upsert(target, { id: 1, amount: 8 }, "id", update).pipe(returning))
    const action = SqQuery.onConflict("id", { update, where: Q.gt(nested, target.amount) })
    const skipped = yield* db.execute(Q.insert(target, { id: 1, amount: 3 }).pipe(action, returning))
    const second = yield* db.execute(Q.insert(target, { id: 1, amount: 9 }).pipe(action, returning))
    return { first, skipped, second }
  }))
  expect(rows).toEqual({ first: [{ amount: 8 }], skipped: [], second: [{ amount: 9 }] })

  const shadow = Table.alias(target, "Excluded")
  const hidden = Q.scalar(Q.select({ amount: incoming }).pipe(Q.from(shadow)))
  const unsafe = Q.upsert(target, { id: 1, amount: 8 }, "id", { amount: Q.coalesce(hidden, 0) })
  expect(() => Renderer.make().render(unsafe)).toThrow(/excluded\(\.\.\.\)/)
})
