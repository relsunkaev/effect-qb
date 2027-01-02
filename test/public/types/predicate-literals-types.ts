import * as Schema from "effect/Schema"
import { Cast, Column, Query as Q, Table, Type } from "effect-qb"

const entries = Table.make("entries", {
  id: Column.int().pipe(Column.brand),
  key: Column.custom(Schema.Literals([1, 2]), Type.int()).pipe(Column.brand),
  value: Column.text().pipe(Column.schema(Schema.NumberFromString)),
  label: Column.text().pipe(Column.nullable)
})
const base = Q.select({ id: entries.id, key: entries.key, label: entries.label, value: entries.value }).pipe(Q.from(entries))
type Row = Q.ResultRow<typeof base>
const byId = base.pipe(Q.where(Q.eq(entries.id, 1)))
const bySet = base.pipe(Q.where(Q.in(entries.id, 1, 2)))
const byNullSafe = base.pipe(Q.where(Q.isNotDistinctFrom(1, entries.id)))
const excluding = base.pipe(Q.where(Q.neq(entries.key, 1)))
declare const one: Row["id"] & 1
declare const two: Row["id"] & 2
declare const original: Q.ResultRow<typeof byId>["id"]
const branded: Q.ResultRow<typeof byId>["id"] = one
const exactId: 1 = original
const second: Q.ResultRow<typeof bySet>["id"] = two
const reversed: Q.ResultRow<typeof byNullSafe>["id"] = one
// @ts-expect-error Direct literals must not satisfy branded outputs.
const unbranded: Q.ResultRow<typeof byId>["id"] = 1
// @ts-expect-error The predicate has narrowed the branded id to 1.
const otherId: Q.ResultRow<typeof byId>["id"] = two
declare const remaining: Q.ResultRow<typeof excluding>["key"]
const onlyTwo: 2 = remaining

Q.eq(entries.value, 42)
Q.eq(42, entries.value)
Q.in(entries.value, 1, 2)
Q.eq(entries.value, Cast.to("42", Type.text()))
// @ts-expect-error Raw comparisons take the decoded value of the column codec.
Q.eq(entries.value, "42")
// @ts-expect-error Reversing operands must not bypass the codec.
Q.eq("42", entries.value)
// @ts-expect-error Variadic comparisons use the same literal binding.
Q.in(entries.value, "42")
// @ts-expect-error Wrapped literals also bind through the column.
Q.isNotDistinctFrom(entries.value, Q.literal("42"))

const label = base.pipe(Q.where(Q.eq(entries.label, "Alice")))
const alternatives = base.pipe(Q.where(Q.in(entries.label, "Alice", "Bob")))
const stored: Q.ResultRow<typeof label>["label"] = "alice"
const storedInSet: Q.ResultRow<typeof alternatives>["label"] = "BOB"
// @ts-expect-error SQL equality still proves non-nullness.
const absent: Q.ResultRow<typeof label>["label"] = null

declare const condition: boolean
const expressionOrRaw = condition ? Q.literal("42") : entries.value
// @ts-expect-error One possible operand still requires the numeric encoder.
Q.eq(entries.value, expressionOrRaw)
// @ts-expect-error Either order must check every possible literal.
Q.eq(expressionOrRaw, entries.value)
// @ts-expect-error A list member may be a literal with the wrong input type.
Q.in(entries.value, expressionOrRaw)
// @ts-expect-error Both bounds have to use the codec input domain.
Q.between(entries.value, expressionOrRaw, 50)
