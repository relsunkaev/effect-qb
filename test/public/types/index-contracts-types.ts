import * as Schema from "effect/Schema"
import { Column, Index, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import type { TableOptionSpec } from "effect-qb/postgres/metadata"

const inventory = Table.make("inventory", { code: Column.text(), amount: Column.int() })
const archived = Table.make("archived", { code: Column.text(), amount: Column.int() })
const fromCatalog: TableOptionSpec = { kind: "index", columns: ["code"] }
inventory.pipe(Table.option(fromCatalog))

// @ts-expect-error an index must have a key
inventory.pipe(Table.option({ kind: "index" }))
// @ts-expect-error columns and keys are mutually exclusive
inventory.pipe(Table.option({ kind: "index", columns: ["code"], keys: [{ kind: "column", column: "code" }] }))
// @ts-expect-error there is no missing field to include
Table.make("inventory", { code: Column.text().pipe(Pg.Column.index({ include: ["missing"] })) })
Table.make("inventory", { code: Column.text().pipe(Pg.Column.index({ include: ["code"] })) })
// @ts-expect-error the predicate must be Boolean
Table.make("inventory", { code: Column.text().pipe(Pg.Column.index({ predicate: Query.literal(42) })) })
// @ts-expect-error a partial index cannot refer to another table
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.where(Query.gt(archived.amount, 0))))
// @ts-expect-error index expressions must be local
inventory.pipe(Table.option({ kind: "index", keys: [{ kind: "expression", expression: Pg.Function.lower(archived.code) }] }))

// @ts-expect-error columns cannot be empty
Table.option({ kind: "index", columns: [] })
// @ts-expect-error keys cannot be empty
Table.option({ kind: "index", keys: [] })
const both = { kind: "column", column: "code", expression: Query.literal(1) } as const
// @ts-expect-error ambiguity inside a key, even in a non-fresh variable
Table.option({ kind: "index", keys: [both] })
// @ts-expect-error selector keys must be a column or an expression
Pg.Index.keys((t: typeof inventory) => [{ column: t.code, expression: Query.literal(1) }])
// @ts-expect-error include is validated even when a key is a runtime string
inventory.pipe(Table.option({ kind: "index", columns: ["code" as string], include: ["missing"] }))
Table.make("inventory", {
  code: Column.text().pipe(Pg.Column.index({ include: ["amount"], predicate: Query.gt(inventory.amount, 0) })),
  amount: Column.int()
})
inventory.pipe(Index.make(t => t.code).pipe(
  Pg.Index.keys(t => [{ expression: Pg.Function.lower(t.code) }]),
  Pg.Index.where(Query.gt(inventory.amount, 0))
))
// @ts-expect-error aggregates cannot be index keys
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.keys(t => [{ expression: Pg.Function.sum(t.amount) }])))
const ranked = Query.gt(Query.rowNumber({ orderBy: [{ value: inventory.amount }] }), 0)
// @ts-expect-error an index predicate may not contain a window
inventory.pipe(Table.option({ kind: "index", columns: ["code"], predicate: ranked }))
// @ts-expect-error the standalone modifier also requires a Boolean
Pg.Index.where(Query.literal(42))
// @ts-expect-error invalid independently of a table's columns
Pg.Column.index({ predicate: Query.literal(42) })
const otherSchema = Pg.Schema.make("archive").table("inventory", { code: Column.text(), amount: Column.int() })
// @ts-expect-error identical table names in another schema do not satisfy ownership
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.where(Query.gt(otherSchema.amount, 0))))
const source = Query.select({ amount: inventory.amount }).pipe(Query.from(inventory))
// @ts-expect-error a scalar subquery is still a subquery
inventory.pipe(Table.option({ kind: "index", keys: [{ kind: "expression", expression: Query.scalar(source) }] }))
// @ts-expect-error a partial index requires an immutable predicate
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.where(Query.isNotNull(Pg.Function.now()))))
// @ts-expect-error raw predicates also need SQL Boolean
Table.option({ kind: "index", columns: ["code"], predicate: Query.literal(42) })
// @ts-expect-error reject known non-immutable expressions in a detached option
Table.option({ kind: "index", keys: [{ kind: "expression", expression: Pg.Function.now() }] })
// @ts-expect-error now is stable, not immutable
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.keys(() => [{ expression: Pg.Function.now() }])))
// @ts-expect-error an inline predicate must be local too
Table.make("inventory", { amount: Column.int().pipe(Pg.Column.index({ predicate: Query.gt(archived.amount, 0) })) })

const strict = Pg.Index.checked()
declare const maybeClass: "int4_ops" | "text_ops"
declare const maybeMethod: "btree" | "gin"
// @ts-expect-error only one of the possible classes accepts integers
Table.make("inventory", { amount: Column.int().pipe(Pg.Index.checkedColumn({ operatorClass: maybeClass })) })
// @ts-expect-error only one of the possible methods supports integer keys
Table.make("inventory", { amount: Column.int().pipe(Pg.Index.checkedColumn({ method: maybeMethod })) })
const payloads = Table.make("payloads", {
  data: Pg.Column.jsonb(Schema.String), tags: Column.text().pipe(Pg.Column.array()), id: Column.int()
})
payloads.pipe(Index.make(t => t.data).pipe(
  Pg.Index.key(t => t.data, { operatorClass: "jsonb_path_ops" }), Pg.Index.using("gin"), strict
))
payloads.pipe(Index.make(t => t.tags).pipe(Pg.Index.using("gin"), strict))
inventory.pipe(Index.make(t => t.amount).pipe(
  Pg.Index.key(t => t.amount, { operatorClass: "int4_minmax_multi_ops" }), Pg.Index.using("brin"), strict
))
inventory.pipe(Index.make(t => t.code).pipe(
  Pg.Index.include(t => t.amount), Pg.Index.uniqueIndex,
  Pg.Index.key(t => t.code, { operatorClass: "text_pattern_ops", order: "asc", nulls: "first", collation: "C" }),
  strict
))
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.using("spgist"), Pg.Index.include(t => t.amount), strict))
// @ts-expect-error plain text has no default GIN class
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.using("gin"), strict))
// @ts-expect-error hash does not support unique indexes
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.using("hash"), Pg.Index.uniqueIndex, strict))
// @ts-expect-error checked applies to the final key, even with modifiers after it
inventory.pipe(Index.make(t => t.code).pipe(strict, Pg.Index.using("hash"), Pg.Index.key(t => t.code, { order: "desc" })))
// @ts-expect-error hash does not support INCLUDE
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.using("hash"), Pg.Index.include(t => t.amount), strict))
// @ts-expect-error hash takes only one key
inventory.pipe(Index.make((t: typeof inventory) => [t.code, t.amount]).pipe(Pg.Index.using("hash"), strict))
// @ts-expect-error operator class incompatible with expression's output type
inventory.pipe(Index.make(t => t.code).pipe(Pg.Index.keys(t => [{ expression: Pg.Function.lower(t.code), operatorClass: "int4_ops" }]), strict))
// @ts-expect-error integer is not collatable
inventory.pipe(Index.make(t => t.amount).pipe(Pg.Index.key(t => t.amount, { collation: "C" }), strict))
// @ts-expect-error JSONB path ops require GIN
payloads.pipe(Index.make(t => t.data).pipe(Pg.Index.key(t => t.data, { operatorClass: "jsonb_path_ops" }), strict))
// @ts-expect-error checked indexes reject redundant INCLUDE members
inventory.pipe(Index.make((t: typeof inventory) => t.code).pipe(Pg.Index.include(t => [t.amount, t.amount]), strict))
// @ts-expect-error checked indexes reject key/include overlap
inventory.pipe(Index.make((t: typeof inventory) => t.code).pipe(Pg.Index.include(t => t.code), strict))
// @ts-expect-error checked inline indexes also detect overlap
Table.make("inventory", { code: Column.text().pipe(Pg.Index.checkedColumn({ include: ["code"] })) })
// @ts-expect-error hash cannot specify NULLS order
Table.make("inventory", { code: Column.text().pipe(Pg.Index.checkedColumn({ method: "hash", nulls: "first" })) })
Table.make("inventory", { code: Column.text().pipe(Pg.Index.checkedColumn({ method: "hash" })) })
Table.make("chars", {
  fixed: Column.char().pipe(Pg.Index.checkedColumn({ operatorClass: "bpchar_ops" })),
  internal: Pg.Column.custom(Schema.String, Pg.Type.custom('"char"')).pipe(Pg.Index.checkedColumn({ operatorClass: "char_ops" }))
})

const trgm = Pg.Extension.install({ name: "pg_trgm", schema: "search", version: "1.6" })
const ops = trgm.operatorClass({ name: "gin_trgm_ops", method: "gin", input: Type.text() })
const contract = { operatorClasses: [ops] } as const
const trigram = { method: "gin", operatorClass: ops.name } as const
Table.make("inventory", { code: Column.text().pipe(Pg.Index.checkedColumn(trigram, contract)) })
inventory.pipe(Index.make(t => t.code).pipe(
  Pg.Index.using("gin"), Pg.Index.key(t => t.code, { operatorClass: ops.name }), Pg.Index.checked(contract)
))
// @ts-expect-error an undeclared class needs a descriptor
Table.make("inventory", { code: Column.text().pipe(Pg.Index.checkedColumn(trigram)) })
// @ts-expect-error operator class must match the key's input
Table.make("inventory", { amount: Column.int().pipe(Pg.Index.checkedColumn(trigram, contract)) })
// @ts-expect-error operator class must match the access method
Table.make("inventory", { code: Column.text().pipe(Pg.Index.checkedColumn({ ...trigram, method: "gist" }, contract)) })
const ext1 = Pg.Extension.install({ name: "search", schema: "ext", version: "1" })
const ext2 = Pg.Extension.install({ name: "search", schema: "ext", version: "2" })
const label1 = ext1.type({ name: "label", schema: Schema.String })
const label2 = ext2.type({ name: "label", schema: Schema.String })
const labelOps = ext1.operatorClass({ name: "label_ops", method: "btree", input: label1 })
const labelIndex = Pg.Index.checkedColumn({ operatorClass: labelOps.name }, { operatorClasses: [labelOps] })
Table.make("labels", { label: label1.column().pipe(labelIndex) })
// @ts-expect-error opclass input is from a different installation
Table.make("labels", { label: label2.column().pipe(labelIndex) })
