import * as Schema from "effect/Schema"
import { Cast, Column, Query as Q, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"
import * as Bulk from "effect-qb/postgres/bulk"

const uuid = "c81a4dea-bc4e-11ed-afa1-0242ac120002"
const pg = Pg.Renderer.make()
const account = Table.make("accounts", {
  id: Column.int().pipe(Column.primaryKey),
  label: Column.text(),
  key: Column.uuid()
})
const row = { id: 1, label: uuid, key: uuid }
const update = Q.update(account, { key: account.label })
const projection = Q.select({ id: account.id, label: account.label, key: account.label }).pipe(Q.from(account))
const copy = Q.insert(account).pipe(Q.from(projection))
// @ts-expect-error Text expressions need an explicit cast to UUID on PostgreSQL.
pg.render(update)
// @ts-expect-error INSERT SELECT assigns a projected SQL type, even when both decode as string.
pg.render(copy)
My.Renderer.make().render(copy)
Sq.Renderer.make().render(update)
pg.render(Q.update(account, { label: account.key }))
pg.render(Q.update(account, { key: Cast.to(account.label, Type.uuid()) }))
pg.render(Q.update(account, { key: Q.literal(uuid) }))
pg.render(Q.insert(account).pipe(Q.from(Q.values([row]))))
pg.render(Q.insert(account).pipe(Q.from(Q.select({ id: Q.literal(2), label: Q.literal(uuid), key: Q.literal(uuid) }))))
const asText = Cast.to(uuid, Type.text())
// @ts-expect-error A cast is a typed SQL operand, not a target-bound literal.
pg.render(Q.insert(account, { ...row, key: asText }))
// @ts-expect-error Type-check each VALUES cell against its target.
pg.render(Q.insert(account).pipe(Q.from(Q.values([row, { ...row, key: asText }]))))
// @ts-expect-error UNNEST expression cells are assigned with the same rules as VALUES.
pg.render(Q.insert(account).pipe(Q.from(Q.unnest({ id: [1], label: [uuid], key: [asText] }, "seed"))))
// @ts-expect-error The update side of UPSERT has its own assignment types.
Pg.Compiler.compile(Q.upsert(account, row, "id", { key: Q.excluded(account.label) }))
// @ts-expect-error A reusable conflict action must not lose the actual target.
pg.render(Q.insert(account, row).pipe(Q.onConflict("id", { update: { key: account.label } })))
// @ts-expect-error The bulk executor already determines the target dialect.
Bulk.upsert(account, [row], { target: "id", update: { key: Q.excluded(account.label) } })
const source = Table.alias(account, "source")
// @ts-expect-error MERGE must check assignments from the source.
pg.render(Q.merge(account, source, Q.eq(account.id, source.id), { whenMatched: { update: { key: source.label } } }))
// @ts-expect-error MERGE inserts have the same requirement.
pg.render(Q.merge(account, source, Q.eq(account.id, source.id), { whenNotMatched: { values: { ...row, key: source.label } } }))

const measures = Table.make("measures", {
  entry: Column.text().pipe(Column.schema(Schema.NumberFromString)),
  other: Column.text(),
  value: Column.int(),
  maybe: Column.text().pipe(Column.nullable)
})
pg.render(Q.update(measures, { entry: 1 }))
pg.render(Q.update(measures, { entry: Q.literal(1) }))
pg.render(Q.update(measures, { entry: measures.other, other: measures.entry }))
// @ts-expect-error The input codec accepts numbers, not encoded strings.
Q.update(measures, { entry: "1" })
// @ts-expect-error A wrapped literal is still an application value.
Q.update(measures, { entry: Q.literal("1") })
// @ts-expect-error SQL variables have to match the stored shape despite equal decoded types.
Q.update(measures, { value: measures.entry })
// @ts-expect-error SQL NULL is not a valid input to the non-null target.
Q.update(measures, { entry: measures.maybe })
const only = Table.make("only", { entry: Column.text().pipe(Column.schema(Schema.NumberFromString)) })
pg.render(Q.insert(only).pipe(Q.from(Q.select({ entry: measures.other }).pipe(Q.from(measures)))))
pg.render(Q.insert(only).pipe(Q.from(Q.select({ entry: measures.maybe }).pipe(Q.from(measures), Q.where(Q.isNotNull(measures.maybe))))))
// @ts-expect-error A SELECT performs no application-side text encoding.
Q.insert(only).pipe(Q.from(Q.select({ entry: measures.value }).pipe(Q.from(measures))))
// @ts-expect-error SQL-level nullability survives the source projection.
Q.insert(only).pipe(Q.from(Q.select({ entry: measures.maybe }).pipe(Q.from(measures))))

const enums = Pg.Schema.make("native_enum")
const left = enums.enum("left", ["yes", "no"])
const right = enums.enum("right", ["yes", "no"])
const id = Pg.domain("id", Column.uuid(), undefined, { notNull: true })
const native = enums.table("native", {
  left: left.column(), right: right.column(), source: left.column(),
  strings: Column.text().pipe(Pg.Column.array()), keys: Column.uuid().pipe(Pg.Column.array()),
  key: id.column(), other: Column.uuid(), maybe: Column.uuid().pipe(Column.nullable), text: Column.text()
})
pg.render(Q.update(native, { left: native.source, key: native.other, other: native.key }))
// @ts-expect-error Equal labels cannot erase PostgreSQL enum identity.
Q.update(native, { left: native.right })
// @ts-expect-error Require the domain base's native SQL type.
Q.update(native, { key: native.text })
// @ts-expect-error Nullable expressions cannot populate a NOT NULL domain.
Q.update(native, { key: native.maybe })
// @ts-expect-error Each array element still needs a native assignment path.
pg.render(Q.update(native, { keys: native.strings }))
pg.render(Q.update(native, { strings: native.keys }))

const projected = Q.select({ id: Q.literal(3), key: Q.literal(uuid), label: Q.literal(uuid) })
// @ts-expect-error A set operation fixes the string output to SQL text before INSERT.
pg.render(Q.insert(account).pipe(Q.from(Q.unionAll(projected, projected))))
declare const optional: { key?: string }
// @ts-expect-error A partial update may have no assignments.
Q.update(account, optional)
declare const unknownFields: Record<string, unknown>
// @ts-expect-error A string index cannot identify the writable columns.
Q.update(account, unknownFields)

// @ts-expect-error An explicit text cast alongside other fields still needs an assignment cast.
pg.render(Q.update(account, { key: Cast.to(account.label, Type.text()), label: account.key }))
// @ts-expect-error Delayed expression inference must not hide unknown columns.
Q.update(account, { key: Cast.to(account.label, Type.uuid()), unknown: "x" })
// @ts-expect-error Delayed expression inference must not hide a sibling's incorrect input.
Q.update(account, { key: Cast.to(account.label, Type.uuid()), label: 1 })
// @ts-expect-error A VALUES row still goes through the destination codec.
Q.insert(only).pipe(Q.from(Q.values([{ entry: "1" }])))
// @ts-expect-error A bulk input still goes through the destination codec.
Q.insert(only).pipe(Q.from(Q.unnest({ entry: ["1"] }, "batch")))
pg.render(Q.insert(only).pipe(Q.from(Q.values([{ entry: 1 }]))))
pg.render(Q.insert(only).pipe(Q.from(Q.unnest({ entry: [1] }, "batch"))))
const json = Table.make("stored_json", {
  text: Pg.Column.jsonb(Schema.Struct({ n: Schema.NumberFromString })),
  same: Pg.Column.jsonb(Schema.Struct({ n: Schema.String })),
  number: Pg.Column.jsonb(Schema.Struct({ n: Schema.Number }))
})
pg.render(Q.update(json, { text: json.same }))
// @ts-expect-error Equal decoded JSON documents can have different storage contracts.
Q.update(json, { text: json.number })
const jsonTarget = Table.make("json_target", {
  text: Pg.Column.jsonb(Schema.Struct({ n: Schema.NumberFromString }))
})
pg.render(Q.insert(jsonTarget).pipe(Q.from(Q.select({ text: json.same }).pipe(Q.from(json)))))
// @ts-expect-error INSERT SELECT transfers stored documents.
Q.insert(jsonTarget).pipe(Q.from(Q.select({ text: json.number }).pipe(Q.from(json))))
const requiredMethod = Table.make("required_method", { id: Column.int(), toString: Column.text() })
// @ts-expect-error The inherited Object method cannot supply an insert value.
Q.insert(requiredMethod, { id: 1 })
Q.insert(requiredMethod, { id: 1, toString: "ok" })

const idDefault = Q.createTable(Table.make("id_default", { id: Column.uuid().pipe(Column.default(asText)) }))
// @ts-expect-error A typed SQL default follows the same native assignment rule.
pg.render(idDefault)
pg.render(Q.createTable(Table.make("literal_default", { id: Column.uuid().pipe(Column.default(Q.literal(uuid))) })))
const generated = Q.createTable(Table.make("generated", {
  label: Column.text(),
  id: Column.uuid().pipe(Column.generated(Q.column("label", Type.text())))
}))
// @ts-expect-error A generated column expression is also an assignment.
pg.render(generated)
