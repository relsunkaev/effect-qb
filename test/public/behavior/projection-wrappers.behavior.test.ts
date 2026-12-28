import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import * as Schema from "effect/Schema"
import { Column, Function as F, Json, Projection, Query as Q, Table } from "#standard"
import * as Pg from "#postgres"
import * as Sq from "#sqlite"

const parents = Table.make("parents", { id: Column.int() })
const children = Table.make("children", { id: Column.int() })
const ids = Q.select({ id: parents.id }).pipe(Q.from(parents), Q.where(Q.eq(parents.id, children.id)))

test("SQL operators resolve their operands when a left join is absent", () => {
  const nonempty = Q.select({ id: parents.id }).pipe(Q.from(parents))
  const total = Q.select({ n: F.count(parents.id) }).pipe(Q.from(parents), Q.where(Q.eq(parents.id, children.id)))
  const read = Q.select({
    id: children.id,
    hasKey: Json.hasKey(Json.buildObject({ id: children.id }), "id"),
    missing: Q.neq(Q.isNull(children.id), true),
    small: Q.lt(F.coalesce(children.id, 0), 3),
    strict: Q.gt(children.id, 3),
    distinct: Q.isDistinctFrom(children.id, 1),
    same: Q.isNotDistinctFrom(children.id, 1),
    exists: Q.exists(ids),
    total: Q.scalar(total),
    emptySet: Q.inSubquery(children.id, ids),
    nonemptySet: Q.inSubquery(children.id, nonempty),
    excluded: Q.notIn(parents.id, children.id, parents.id),
    between: Q.between(parents.id, 2, children.id)
  }).pipe(Q.from(parents), Q.leftJoin(children, Q.eq(parents.id, children.id)), Q.where(Q.isNull(children.id)))
  const projection = Projection.compile(read)
  const sqlite = new Database(":memory:")
  try {
    sqlite.exec("create table parents(id int); create table children(id int); insert into parents values(1)")
    const statement = Sq.Renderer.make().render(read)
    const rows = sqlite.query<Projection.FlatRow, Array<string | number>>(statement.sql)
      .all(...statement.params as (number | string)[])
    const result = projection.decodeRows(statement, rows)
    expect(result).toMatchObject([{
      id: null, hasKey: true, missing: false, small: true, strict: null, distinct: true, same: false,
      exists: false, total: "0", emptySet: false, nonemptySet: null, excluded: false, between: false
    }])
    const accepts = Schema.is(projection.schema)
    expect(accepts(result[0])).toBe(true)
    expect(accepts({ ...result[0], strict: true })).toBe(false)
    expect(accepts({ ...result[0], hasKey: null })).toBe(false)
  } finally {
    sqlite.close()
  }
})

test("quantified comparisons can return a boolean for an empty subquery and NULL for a nonempty one", () => {
  const read = Q.select({
    parent: parents.id,
    any: Q.compareAny(children.id, ids, "eq"),
    all: Q.compareAll(children.id, ids, "eq")
  }).pipe(Q.from(parents), Q.leftJoin(children, Q.eq(parents.id, children.id)), Q.where(Q.isNull(children.id)))
  const projection = Projection.compile(read)
  const statement = Pg.Renderer.make().render(read)
  for (const row of [{ parent: 1, any: false, all: true }, { parent: 1, any: null, all: null }]) {
    expect(projection.decode(statement, row)).toEqual(row)
    expect(Schema.is(projection.schema)(row)).toBe(true)
  }
})

test("JSON paths and lengths always declare their projection nullability", () => {
  const docs = Table.make("docs", { data: Column.json(Schema.Struct({ id: Schema.Number })) })
  const query = Q.select({
    size: Json.length(docs.data),
    value: docs.data.id,
    text: docs.data.id.pipe(Json.text)
  }).pipe(Q.from(docs))
  const projection = Projection.compile(query)
  for (const column of projection.columns) {
    expect(["never", "maybe"]).toContain(column.nullability)
  }
})
