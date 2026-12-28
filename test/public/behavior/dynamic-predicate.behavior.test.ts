import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Projection, Query as Q } from "#standard"
import * as Sq from "#sqlite"

test("runtime predicate lists preserve SQL NULL, decisive booleans, and empty identities", () => {
  const query = Q.select({
    unknownAnd: Q.andAll([null, true]),
    unknownOr: Q.orAll([null, false]),
    falseAnd: Q.andAll([false, null]),
    trueOr: Q.orAll([true, null]),
    emptyAnd: Q.andAll([]),
    emptyOr: Q.orAll([])
  })
  const rendered = Sq.Renderer.make().render(query)
  const db = new Database(":memory:")
  try {
    const rows = db.query<Projection.FlatRow, number[]>(rendered.sql).all(...rendered.params.map(Number))
    expect(Projection.compile(query).decodeRows(rendered, rows)).toEqual([{
      unknownAnd: null,
      unknownOr: null,
      falseAnd: false,
      trueOr: true,
      emptyAnd: true,
      emptyOr: false
    }])
  } finally {
    db.close()
  }
})
