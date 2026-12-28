import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Json, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const docs = Table.make("docs", {
  id: Column.int(),
  data: Pg.Column.jsonb(Schema.Array(Schema.String))
})

test("GROUP BY keeps different JSON mutation modes and reuses the matching parameter slots", () => {
  const path = Json.index(0)
  const set = Json.set(docs.data, path, "x")
  const replace = Json.set(docs.data, path, "x", { createMissing: false })
  const before = Pg.Jsonb.insert(docs.data, path, "x")
  const after = Pg.Jsonb.insert(docs.data, path, "x", { insertAfter: true })
  const query = Query.select({ set, replace, before, after }).pipe(
    Query.from(docs), Query.groupBy(set, replace, before, after, set)
  )
  const { sql } = Pg.Renderer.make().render(query)
  expect(sql.split(" group by ")[1]).toBe([
    'jsonb_set("docs"."data", array[$1], cast($2 as jsonb), true)',
    'jsonb_set("docs"."data", array[$3], cast($4 as jsonb), false)',
    'jsonb_insert("docs"."data", array[$5], cast($6 as jsonb), false)',
    'jsonb_insert("docs"."data", array[$7], cast($8 as jsonb), true)'
  ].join(", "))
})

test("a quoted dot in a function name differs from a qualified name in GROUP BY", () => {
  const signature = { parameters: [Type.int()], returns: Type.int() } as const
  const dotted = Pg.Function.define({ ...signature, name: "app.increment" })(docs.id)
  const qualified = Pg.Function.define({ ...signature, name: "increment", schema: "app" })(docs.id)
  const query = Query.select({ dotted, qualified }).pipe(
    Query.from(docs), Query.groupBy(dotted, qualified)
  )
  expect(Pg.Renderer.make().render(query).sql).toContain(
    'group by "app.increment"("docs"."id"), "app"."increment"("docs"."id")'
  )
})
