import * as Schema from "effect/Schema"
import { Column, Query } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const predicate = Pg.SchemaExpression.fromSql("VALUE IS NOT NULL")
const app = Pg.Schema.make("app", { casing: { types: "snake_case" } })
const payload = Pg.Column.jsonb(Schema.String).pipe(
  Pg.Column.checkJsonSchema(),
  Pg.Column.checkJsonSchema({ name: "explicit" })
)
const firstSource: "derived" = payload.metadata.checks[0].source
const secondName: "explicit" = payload.metadata.checks[1].name
const combined = app.domain("eventPayload", payload, value => Query.isNotNull(value), {
  checks: { custom: predicate }
})
type Names = typeof combined.checks[number]["name"]
const names: Names[] = ["event_payload_check", "event_payload_json_schema_check", "explicit", "custom"]
// @ts-expect-error check names are the actual names used by the DDL
names.push("eventPayload_check")

const onlyExtras = app.domain("positive", Column.int(), undefined, {
  name: "unused", checks: { positive_check: predicate, unused: predicate }
})
const extra: "positive_check" | "unused" = onlyExtras.checks[0]!.name
const automatic = Pg.domain("automatic", Column.int(), v => Query.gt(v, 0))
const defaultName: "automatic_check" = automatic.checks[0]!.name
const amount = Column.int()
Pg.domain<"amount", typeof amount>("amount", amount, v => Query.gt(v, 0), { name: "legacy" })
const named = Pg.domain("amount", Column.int(), value => Query.gt(value, 0), { name: "gt_zero" })
const retained: "gt_zero" = named.checks[0]!.name
declare const dynamic: string
Pg.domain("amount", Column.int(), value => Query.gt(value, 0), { name: dynamic, checks: { other: predicate } })
Pg.domain("other", payload, undefined, { checks: { [dynamic]: predicate } })

const checked = Column.json(Schema.String).pipe(Pg.Column.checkJsonSchema({ name: "entry_check" }))
// @ts-expect-error an implicit predicate also participates when no options are supplied
Pg.domain("entry", checked, value => Query.isNotNull(value))
// @ts-expect-error numeric JavaScript keys become string identifiers
Pg.domain("amount", Column.int(), v => Query.gt(v, 0), { name: "1", checks: { 1: predicate } })
// @ts-expect-error explicit predicate name duplicates a trusted DDL check
Pg.domain("value", Column.int(), v => Query.gt(v, 0), { name: "check", checks: { check: predicate } })
// @ts-expect-error implicit predicate name is derived from the physical domain name
app.domain("positiveValue", Column.int(), v => Query.gt(v, 0), { checks: { positive_value_check: predicate } })
// @ts-expect-error base check conflicts with the explicit predicate
Pg.domain("entry", payload, value => Query.isNotNull(value), { name: "explicit" })
// @ts-expect-error generated JSON check conflicts with a trusted DDL check
Pg.domain("entry", payload, undefined, { checks: { entry_json_schema_check: predicate } })
// @ts-expect-error the two inline checks resolve to the same generated name
Pg.domain("duplicate", Column.json(Schema.String).pipe(Pg.Column.checkJsonSchema(), Pg.Column.checkJsonSchema()))
// @ts-expect-error trusted predicates still require valid check identifiers
Pg.domain("named", Column.int(), undefined, { checks: { "": predicate } })
