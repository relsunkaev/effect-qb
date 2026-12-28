import * as Schema from "effect/Schema"
import { Column, Json, Projection, Query as Q, Table } from "effect-qb"
import * as Sq from "effect-qb/sqlite"

const docs = Table.make("docs", {
  payload: Column.json(Schema.Struct({ count: Schema.NumberFromString, spare: Schema.String }))
})
const inserted = Json.insert(Json.toJson({}), Json.key("value"), docs.payload.count)
const plan = Q.select({
  source: docs.payload,
  deleted: Json.get(Json.delete_(docs.payload.spare), Json.key("count")),
  inserted: Json.get(inserted, Json.key("value")),
  merged: Json.get(Sq.Json.merge(docs.payload, { added: true }), Json.key("count"))
}).pipe(Q.from(docs))
const schema = Q.resultSchema(plan)
const compiled = Projection.compile(plan)
const valid: typeof schema.Type = {
  source: { count: 42, spare: "ok" }, deleted: "42", inserted: "42", merged: "42"
}
const decoded: ReturnType<typeof compiled.decode> = valid
// @ts-expect-error the whole source is decoded, but the surviving SQL field remains stored
const badDelete: typeof schema.Type = { ...decoded, deleted: 42 }
// @ts-expect-error inserting a stored field does not run the original column codec
const badInsert: typeof schema.Type = { ...decoded, inserted: 42 }
// @ts-expect-error the patch leaves the stored string intact
const badMerge: typeof schema.Type = { ...decoded, merged: 42 }
