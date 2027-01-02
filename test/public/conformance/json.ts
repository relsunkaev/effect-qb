import * as Schema from "effect/Schema"
import { Column, Json, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const docs = Table.make("json_features", {
  data: Column.json(Schema.Array(Schema.String)),
  item: Column.json(Schema.Struct({ count: Schema.Number }))
})
const last = Json.focus().index(-1)
const inserted = Json.insert(docs.data, last, "new")
const after = docs.data.pipe(Json.index(-1), Json.insert("new", { insertAfter: true }))
const servers = ["postgres", "mysql"] as const
const postgres = ["postgres"] as const

export const jsonScenarios = {
  jsonInsertArrayIndex: {
    plan: Query.update(docs, { data: inserted }),
    supported: servers
  },
  jsonInsertAfter: {
    plan: Query.select({ value: Json.length(after) }).pipe(Query.from(docs)),
    supported: servers
  },
  jsonContainment: {
    plan: Query.select({ value: Json.contains(docs.item, { count: 1 }) }).pipe(Query.from(docs)),
    supported: servers
  },
  jsonWildcard: {
    plan: Query.select({ value: Json.pathExists(docs.data.pipe(Json.wildcard())) }).pipe(Query.from(docs)),
    supported: servers
  },
  jsonSlice: {
    plan: Query.select({ value: Json.get(docs.data, Json.slice(-2, -1)) }).pipe(Query.from(docs)),
    supported: servers
  },
  jsonDescend: {
    plan: Query.select({ value: Json.get(docs.item.pipe(Json.descend(), Json.key("count"))) }).pipe(Query.from(docs)),
    supported: servers
  },
  jsonUnboundedDescend: {
    plan: Query.select({ value: Json.get(docs.item, Json.descend()) }).pipe(Query.from(docs)),
    supported: postgres
  },
  jsonDescendingSlice: {
    plan: Query.select({ value: Json.get(docs.data, Json.slice(2, 1)) }).pipe(Query.from(docs)),
    supported: postgres
  },
  jsonWideIndex: {
    plan: Query.select({ value: Json.get(docs.data, Json.index(2147483648)) }).pipe(Query.from(docs)),
    supported: ["mysql", "sqlite"]
  },
  jsonLargeIndex: {
    plan: Query.select({ value: Json.get(docs.data, Json.index(4294967296)) }).pipe(Query.from(docs)),
    supported: ["sqlite"]
  },
  jsonStripNulls: {
    plan: Query.select({ value: Pg.Json.stripNulls(docs.item) }).pipe(Query.from(docs)),
    supported: postgres
  },
  jsonPathMatch: {
    plan: Query.select({ value: Pg.Json.pathMatch(docs.item, "$.count == 1") }).pipe(Query.from(docs)),
    supported: postgres
  }
} as const
