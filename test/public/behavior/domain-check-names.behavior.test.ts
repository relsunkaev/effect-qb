import { expect, test } from "bun:test"
import * as Schema from "effect/Schema"
import { Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const predicate = Pg.SchemaExpression.fromSql("VALUE IS NOT NULL")
const app = Pg.Schema.make("app", { casing: { types: "snake_case" } })
const payload = Pg.Column.jsonb(Schema.String).pipe(
  Pg.Column.checkJsonSchema(),
  Pg.Column.checkJsonSchema({ name: "explicit" })
)

test("domains use physical names for implicit predicates and inline JSON checks", () => {
  const domain = app.domain("eventPayload", payload, value => Query.isNotNull(value), {
    checks: { custom: predicate }
  })
  expect(domain.checks.map(entry => entry.name)).toEqual([
    "event_payload_check", "event_payload_json_schema_check", "explicit", "custom"
  ])
  const extras = app.domain("positive", Column.int(), undefined, {
    name: "unused", checks: { positive_check: predicate, unused: predicate }
  })
  expect(extras.checks.map(entry => entry.name)).toEqual(["positive_check", "unused"])
})

test("dynamically named domain checks cannot collide", () => {
  const make = (key: string) => app.domain("eventPayload", payload, value => Query.isNotNull(value), {
    checks: { [key]: predicate }
  })
  for (const name of ["event_payload_check", "event_payload_json_schema_check", "explicit"]) {
    expect(() => make(name)).toThrow(`Duplicate domain check name '${name}'`)
  }
})
