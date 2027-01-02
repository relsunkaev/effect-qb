import * as Schema from "effect/Schema"
import { Checked, Column, Query as Q, Table } from "effect-qb"
import * as My from "effect-qb/mysql"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const items = Table.make("preserved_items", {
  id: Column.int().pipe(Column.primaryKey),
  revision: Column.int(),
  note: Column.text().pipe(Column.nullable),
  active: Column.boolean().pipe(Column.default(Q.literal(true))),
  derived: Column.int().pipe(Column.generated(Q.literal(1)))
})
const output = { key: items.id, fields: { rev: items.revision, content: items.note }, active: items.active, generated: items.derived }
const write = Q.insert(items, { id: 42, revision: 7, note: null })
const insert = write.pipe(Checked.returningPreserved(output))
declare const inserted: Q.ResultRow<typeof insert>
const id: 42 = inserted.key
const revision: 7 = inserted.fields.rev
const empty: null = inserted.fields.content
const row: Q.ResultRow<typeof insert> = { key: 42, fields: { rev: 7, content: null }, active: false, generated: 2 }
// @ts-expect-error The projected alias reads the assigned id.
const wrongId: Q.ResultRow<typeof insert> = { ...row, key: 1 }
// @ts-expect-error An omitted default does not prove a returned value.
const defaultValue: true = inserted.active
// @ts-expect-error A generated value is independent of the assignment.
const generated: 1 = inserted.generated
const normal = write.pipe(Q.returning(output))
declare const ordinary: Q.ResultRow<typeof normal>
// @ts-expect-error Ordinary RETURNING permits triggers to replace the literal.
const triggered: 42 = ordinary.key
Pg.Executor.make().execute(insert)
Sq.Executor.make().execute(insert)
// @ts-expect-error Opting in does not make RETURNING supported by MySQL.
My.Executor.make().execute(insert)

const update = Q.update(items, { revision: 9, note: "new", active: false }).pipe(
  Q.where(Q.and(Q.eq(items.revision, 7), Q.eq(items.id, 1), Q.isNull(items.note))),
  Checked.returningPreserved(output)
)
declare const changed: Q.ResultRow<typeof update>
const newRevision: 9 = changed.fields.rev
const newNote: "new" = changed.fields.content
const inactive: false = changed.active
const untouched: 1 = changed.key
const alias = Table.alias(items, "target")
const late = Q.update(alias, { note: null }).pipe(
  Checked.returningPreserved({ value: alias.note }), Q.where(Q.isNotNull(alias.note))
)
const cleared: null = ({} as Q.ResultRow<typeof late>).value

const expression = Q.update(items, { revision: items.revision }).pipe(Checked.returningPreserved(output))
declare const computed: Q.ResultRow<typeof expression>
// @ts-expect-error A source expression is not a known value.
const assumed: 1 = computed.fields.rev
const unusual = Table.make("decoded", { x: Column.text().pipe(Column.schema(Schema.NumberFromString)) })
const decoded = Q.insert(unusual, { x: 1 }).pipe(Checked.returningPreserved({ x: unusual.x }))
// @ts-expect-error A changing codec does not preserve the database value.
const transformed: 1 = ({} as Q.ResultRow<typeof decoded>).x

const source = Q.select({ id: Q.literal(5), revision: Q.literal(1) })
const fromSource = Q.insert(items).pipe(Q.from(source), Checked.returningPreserved(output))
// @ts-expect-error INSERT SELECT is not a single inline assignment.
const copied: 5 = ({} as Q.ResultRow<typeof fromSource>).key
const conflict = write.pipe(Q.onConflict("id", { update: { revision: 10 } }), Checked.returningPreserved(output))
// @ts-expect-error An update on conflict may return a different value.
const prior: 7 = ({} as Q.ResultRow<typeof conflict>).fields.rev
// @ts-expect-error A later conflict clause cannot invalidate preserved values.
insert.pipe(Q.onConflict("id"))
// @ts-expect-error The modifier supports inserts and updates only.
Q.delete(items).pipe(Checked.returningPreserved(output))
// @ts-expect-error The same projection validation as returning applies.
write.pipe(Checked.returningPreserved({}))
// @ts-expect-error Cannot attach a second RETURNING clause.
insert.pipe(Q.returning({ k: items.id }))

declare const patch: { readonly revision: 1, readonly note: "a" } | { readonly revision: 2, readonly note: "b" }
const either = Q.update(items, patch).pipe(Checked.returningPreserved({ rev: items.revision, text: items.note }))
const branch: Q.ResultRow<typeof either> = { rev: 2, text: "b" }
// @ts-expect-error Branches of a union assignment must not be mixed.
const impossible: Q.ResultRow<typeof either> = { rev: 2, text: "a" }
declare const optional: { readonly revision: 4, readonly note?: "x" }
const maybe = Q.update(items, optional).pipe(Checked.returningPreserved({ value: items.note }))
const omitted: Q.ResultRow<typeof maybe> = { value: null }
const old: Q.ResultRow<typeof maybe> = { value: "old" }

const sourceRows = Table.alias(items, "other")
const joined = Q.update(items, { revision: 8 }).pipe(
  Q.from(sourceRows), Q.where(Q.eq(items.id, sourceRows.id)),
  Checked.returningPreserved({ rev: items.revision, other: sourceRows.revision })
)
declare const joinedRow: Q.ResultRow<typeof joined>
const own: 8 = joinedRow.rev
// @ts-expect-error A namesake source column did not receive this assignment.
const foreign: 8 = joinedRow.other
const literal = Q.update(items, { note: Q.literal("typed") }).pipe(Checked.returningPreserved({ value: items.note }))
const typed: "typed" = ({} as Q.ResultRow<typeof literal>).value
const merged = Q.merge(items, sourceRows, Q.eq(items.id, sourceRows.id), { whenMatched: { update: { revision: 2 } } })
// @ts-expect-error MERGE may choose a different action.
merged.pipe(Checked.returningPreserved(output))

declare const protectedOrOrdinary: typeof insert | typeof normal
// @ts-expect-error The asserted branch cannot admit an unverified conflict update.
protectedOrOrdinary.pipe(Q.onConflict("id"))

const mapped = Table.make("mapped", {
  title: Column.text().pipe(Column.schema(Schema.Trim), Column.nullable),
  note: Column.text().pipe(Column.driverValueMapping({ toDriver: String }))
})
const normalized = Q.insert(mapped, { title: "original", note: "value" }).pipe(
  Checked.returningPreserved({ title: mapped.title, note: mapped.note })
)
const result: Q.ResultRow<typeof normalized> = { title: "rewritten", note: "mapped" }
