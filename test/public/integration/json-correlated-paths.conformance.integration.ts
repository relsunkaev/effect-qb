import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Json, Query } from "effect-qb"
import { Executor, Jsonb } from "effect-qb/postgres"
import { runPostgres } from "./helpers.ts"

test("JSON edits retain the selected root through keys, properties and indexes", async () => {
  const object = Jsonb.buildObject({ keep: "yes", item: { info: { n: 1 }, tags: ["a"] } })
  const array = Jsonb.buildArray(Jsonb.buildObject({ info: { n: 2 }, tags: ["b"] }))
  const left = object.pipe(Json.key("item"))
  const right = array.pipe(Jsonb.index(0))
  for (const useObject of [true, false]) {
    const item = useObject ? left : right
    const leaf = useObject ? left.info.n : right.info.n
    const info = Json.get(item, Json.key("info"))
    const query = Query.select({
      changed: Json.set(leaf, true),
      added: Jsonb.insert(Json.get(item, Json.key("added")), 3),
      removed: Jsonb.remove(Json.get(info).n),
      tagged: Json.set(Json.get(item, Json.key("tags"))[0]!, "updated")
    })
    const expected: Query.ResultRow<typeof query> = useObject ? {
      changed: { keep: "yes", item: { info: { n: true }, tags: ["a"] } },
      added: { keep: "yes", item: { info: { n: 1 }, tags: ["a"], added: 3 } },
      removed: { keep: "yes", item: { info: {}, tags: ["a"] } },
      tagged: { keep: "yes", item: { info: { n: 1 }, tags: ["updated"] } }
    } : {
      changed: [{ info: { n: true }, tags: ["b"] }],
      added: [{ info: { n: 2 }, tags: ["b"], added: 3 }],
      removed: [{ info: {}, tags: ["b"] }],
      tagged: [{ info: { n: 2 }, tags: ["updated"] }]
    }
    const [row] = await runPostgres(Executor.make().execute(query))
    expect(row).toEqual(expected)
    expect(Schema.is(Query.resultSchema(query))(row)).toBe(true)
  }
})
