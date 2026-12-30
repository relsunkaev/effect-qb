import { Casing, Column, Query as Q, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Schema from "effect/Schema"

const pg = Pg.Renderer.make()
const a = Table.make("a", { id: Column.int(), x: Column.int() })
const t = Table.make("t", { id: Column.int() })
const wrong = Table.make("a", { id: Column.int(), x: Column.text() })
const nullable = Table.make("a", { id: Column.int().pipe(Column.nullable) })
const decoded = Table.make("a", { x: Column.text().pipe(Column.schema(Schema.NumberFromString)) })
const wrongInt = Table.make("a", { id: Column.real() })
const subset = Table.make("a", { id: Column.int() })
const q = Q.select({ id: a.id }).pipe(Q.from(a))
pg.render(Q.select({ id: subset.id }).pipe(Q.from(a)))
pg.render(Q.select({ id: wrong.id }).pipe(Q.from(t), Q.leftJoin(a, Q.eq(a.id, t.id))))
// @ts-expect-error The SQL column has a different type.
Q.select({ x: wrong.x }).pipe(Q.from(a))
// @ts-expect-error Different application codecs cannot substitute for each other.
Q.select({ x: decoded.x }).pipe(Q.from(wrong))
// @ts-expect-error A value from this nullable binding can be null.
Q.select({ id: a.id }).pipe(Q.from(nullable))
// @ts-expect-error Same runtime type does not imply the same database type.
Q.select({ id: wrongInt.id }).pipe(Q.from(a))
// @ts-expect-error A later join cannot supply this column.
pg.render(Q.select({ x: wrong.x }).pipe(Q.from(t), Q.innerJoin(a, Q.eq(a.id, t.id))))
// @ts-expect-error Check the incoming side of an unaliased same-schema join.
Q.innerJoin(a, Q.eq(wrongInt.id, t.id))
// @ts-expect-error Check the existing side, too.
q.pipe(Q.innerJoin(t, Q.eq(wrongInt.id, t.id)))
// @ts-expect-error A predicate cannot assume a different codec.
q.pipe(Q.where(Q.eq(wrong.x, "x")))
const lateral = Q.select({ id: a.id }).pipe(Q.lateral("corr"))
const independent = Q.select({ id: Q.literal(1) }).pipe(Q.lateral("independent"))
q.pipe(Q.leftJoin(lateral, true))
q.pipe(Q.rightJoin(independent, true))
// @ts-expect-error RIGHT cannot reference the left side from its source.
q.pipe(Q.rightJoin(lateral, true))
// @ts-expect-error FULL cannot reference the left side from its source.
q.pipe(Q.fullJoin(lateral, true))
const items = Table.make("line_items", { id: Column.int() })
const rows = Pg.Schema.make("MyApp").pipe(Casing.withCasing("snake_case")).table("LineItems", { id: Column.int() })
const alias = Table.alias(items, "other")
const line = Q.select({ id: rows.id }).pipe(Q.from(rows))
pg.render(line.pipe(Q.innerJoin(alias, Q.eq(rows.id, alias.id))))
// @ts-expect-error Adding an ordinary alias must preserve earlier physical names.
line.pipe(Q.crossJoin(alias), Q.crossJoin(items))
// @ts-expect-error Both sources render the same identifier.
line.pipe(Q.innerJoin(items, Q.eq(rows.id, items.id)))

// The source name can vary even when its emitted spelling cannot.
declare const capitalized: boolean
const folded = Table.make(capitalized ? "Foo" : "foo", { id: Column.int() }).pipe(Casing.withCasing("snake_case"))
const upper = Table.make("FOO", { id: Column.int() }).pipe(Casing.withCasing("PascalCase"))
const lower = Table.make("FOO", { id: Column.int() }).pipe(Casing.withCasing("snake_case"))
const base = Q.select({ one: Q.literal(1) }).pipe(Q.from(folded))
base.pipe(Q.crossJoin(upper))
base.pipe(Q.leftJoin(upper, true))
// @ts-expect-error Both logical alternatives render as foo, which collides with the second source.
base.pipe(Q.crossJoin(lower))

const first = Symbol(), second = Symbol()
const d = Q.scoped(q.pipe(Q.as("tmp")), first)
const e = Q.scoped(q.pipe(Q.as("tmp")), second)
pg.render(Q.select({ id: d.columns.id }).pipe(Q.from(d)))
// @ts-expect-error These structurally identical projections have different owners.
Q.select({ id: d.id }).pipe(Q.from(e))
const cte = Q.scoped(q.pipe(Q.with("tmp")), first)
// @ts-expect-error Source kind does not cancel the selected token.
Q.select({ id: e.id }).pipe(Q.from(cte))
const v = Q.scoped(Pg.View.make("tmp", q), second)
pg.render(Q.select({ id: v.id }).pipe(Q.from(v)))
// @ts-expect-error A view with another identity cannot borrow a CTE field.
Q.select({ id: cte.id }).pipe(Q.from(v))
// @ts-expect-error Require an actual unique symbol.
Q.scoped(q.pipe(Q.as("tmp")), Symbol())

const customer = Q.scoped(a, first)
const supplier = Q.scoped(a, second)
pg.render(Q.select({ id: customer.id }).pipe(Q.from(customer)))
// @ts-expect-error The two tables use distinct ownership tokens.
Q.select({ id: supplier.id }).pipe(Q.from(customer))
// @ts-expect-error An unscoped declaration cannot stand in for an explicitly scoped one.
Q.select({ id: a.id }).pipe(Q.from(customer))
// @ts-expect-error Do not lose ownership by replacing the source with an unscoped one.
Q.select({ id: customer.id }).pipe(Q.from(a))
const aliasA = Q.scoped(Table.alias(a, "other"), first)
const aliasB = Q.scoped(Table.alias(a, "other"), second)
pg.render(q.pipe(Q.innerJoin(aliasA, Q.eq(aliasA.id, a.id))))
// @ts-expect-error Fast join operand checks must also compare explicit alias identities.
q.pipe(Q.innerJoin(aliasB, Q.eq(aliasA.id, a.id)))
const one = Q.select({ id: Q.literal(1) }).pipe(Q.as("tmp"))
const many = q.pipe(Q.as("tmp"))
// @ts-expect-error A projection of a literal cannot decode an arbitrary integer as 1.
Q.select({ id: one.id }).pipe(Q.from(many))
const series = Pg.Query.generateSeries(a.id, 10)
pg.render(q.pipe(Q.leftJoin(series, true)))
// @ts-expect-error A table function can be implicitly lateral.
q.pipe(Q.rightJoin(series, true))
const unstamped = Table.alias(a, "other")
// @ts-expect-error An alias with an explicit owner cannot be bound to an unscoped declaration.
Q.select({ id: aliasA.id }).pipe(Q.from(unstamped))
// @ts-expect-error The same owner rule applies to JOIN ON.
q.pipe(Q.innerJoin(unstamped, Q.eq(aliasA.id, a.id)))
