import assert from "node:assert/strict"
import { Column, Query, Table } from "effect-qb"
import { Renderer } from "effect-qb/postgres"
import * as DirectQuery from "effect-qb/query"
import { make as makeRenderer } from "effect-qb/postgres/renderer"

for (const entry of ["effect-qb", "effect-qb/postgres", "effect-qb/mysql", "effect-qb/sqlite"]) {
  for (const [name, namespace] of Object.entries(await import(entry))) {
    if (namespace === null || typeof namespace !== "object") continue
    const subpath = name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase()
    const path = `${entry}/${subpath}`
    const direct = await import(path)
    assert.deepEqual(Object.keys(direct).sort(), Object.keys(namespace).sort(), path)
    for (const key of Object.keys(namespace)) {
      assert.equal(direct[key], namespace[key], `${path}.${key}`)
    }
  }
}

const users = Table.make("users", { id: Column.text().pipe(Column.primaryKey), email: Column.text() })
const lookup = query => query.select({ email: users.email }).pipe(
  query.from(users),
  query.where(query.eq(users.id, "alice"))
)
const original = Renderer.make().render(lookup(Query))
const direct = makeRenderer().render(lookup(DirectQuery))
assert.equal(direct.sql, original.sql)
assert.deepEqual(direct.params, original.params)
assert.deepEqual(direct.params, ["alice"])
