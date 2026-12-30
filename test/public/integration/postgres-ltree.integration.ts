import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { Column, Index, Query, Statement } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Ltree from "effect-qb/postgres/ltree"
import { planPostgresSchemaDiff } from "../../../packages/database/src/internal/postgres-schema-diff.js"
import { runPostgres, withPostgresLock } from "./helpers.ts"

test("PostgreSQL searches ltree paths, including equality, outside the search path", () =>
  withPostgresLock(() => runPostgres(Pg.Executor.withTransaction(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql.unsafe("create schema qb_ltree")
    yield* sql.unsafe("create extension if not exists ltree with schema qb_ltree")
    const [extension] = yield* sql.unsafe<{ name: string }>(
      "select nspname as name from pg_extension join pg_namespace on extnamespace = pg_namespace.oid where extname = 'ltree'"
    )
    yield* sql.unsafe("set local search_path = pg_catalog")
    const tree = Ltree.make(extension!.name)
    const sections = Pg.Schema.make("qb_ltree").table("sections", {
      path: tree.column(),
      pattern: tree.patternType().column().pipe(Column.nullable)
    }).pipe(Index.make(t => t.path).pipe(Pg.Index.using("gist")))
    const plan = planPostgresSchemaDiff(
      Pg.Metadata.fromDiscoveredValues([sections]), Pg.Metadata.fromDiscoveredValues([])
    )
    expect(plan.safeChanges.map(change => change.kind)).toEqual(["createSchema", "createTable", "createIndex"])
    for (const change of plan.safeChanges) {
      if (change.kind !== "createSchema") yield* sql.unsafe(change.sql!)
    }
    yield* Pg.Executor.insertMany(sections, [
      { path: "Shop", pattern: null },
      { path: "Shop.Books", pattern: "Shop.*.Maps" },
      { path: "Shop.Books.Maps", pattern: "Shop.*.Maps" },
      { path: "Staff", pattern: null }
    ])

    const read = Pg.Executor.make().pipe(Pg.Executor.readOnly)
    const branch = read.prepare(Statement.make({ root: sections.path }, ({ root }) =>
      Query.select({
        path: sections.path,
        ancestor: tree.ancestorOf(sections.path, root),
        depth: tree.depth(sections.path),
        leaf: tree.subpath(sections.path, -1),
        prefix: tree.subpath(sections.path, 0, 1),
        child: tree.concat(sections.path, "New"),
        matches: tree.matches(sections.path, sections.pattern)
      }).pipe(Query.from(sections), Query.where(tree.descendantOf(sections.path, root)),
        Query.orderBy(tree.depth(sections.path)))))
    expect(yield* branch.execute({ root: "Shop" })).toEqual([
      { path: "Shop", ancestor: true, depth: 1, leaf: "Shop", prefix: "Shop", child: "Shop.New", matches: null },
      { path: "Shop.Books", ancestor: false, depth: 2, leaf: "Books", prefix: "Shop", child: "Shop.Books.New", matches: false },
      { path: "Shop.Books.Maps", ancestor: false, depth: 3, leaf: "Maps", prefix: "Shop", child: "Shop.Books.Maps.New", matches: true }
    ])
    expect(yield* branch.execute({ root: "Staff" })).toEqual([
      { path: "Staff", ancestor: true, depth: 1, leaf: "Staff", prefix: "Staff", child: "Staff.New", matches: null }
    ])
    const parents = Query.select({ path: sections.path }).pipe(
      Query.from(sections),
      Query.where(tree.ancestorOf(sections.path, "Shop.Books.Maps")),
      Query.where(tree.matches(sections.path, "*{2}"))
    )
    expect(yield* read.execute(parents)).toEqual([{ path: "Shop.Books" }])
    const paths = Query.select({ path: sections.path, pattern: sections.pattern })
      .pipe(Query.from(sections), Query.as("paths"))
    const matching = Query.select({ path: paths.path, pattern: paths.pattern }).pipe(
      Query.from(paths), Query.where(tree.matches(paths.path, paths.pattern))
    )
    expect(yield* read.execute(matching)).toEqual([{ path: "Shop.Books.Maps", pattern: "Shop.*.Maps" }])
    yield* sql.unsafe("drop schema qb_ltree cascade")
  })))))
