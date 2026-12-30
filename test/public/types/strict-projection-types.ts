import * as Schema from "effect/Schema"
import { Column, Projection, Query as Q, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"

const a = Table.make("a", { id: Column.int(), name: Column.text() })
const archived = Table.make("archived", { stored: Column.int(), name: Column.text() })
const encoded = Table.make("encoded", { id: Column.text().pipe(Column.schema(Schema.NumberFromString)) })
const read = Q.select({ id: a.id }).pipe(Q.from(a))
const sqlite = Sq.Renderer.make()
const decoder = Projection.compileStrict(read, sqlite)
const other = Projection.compileStrict(Q.select({ id: Q.as(archived.stored, "sql_id") }).pipe(Q.from(archived)), sqlite)
const compatible: { readonly id: number } = decoder.decode(other.rendered, { sql_id: 2 })
const rebound = read.pipe(Q.with("rebound"))
const viaCte = Projection.compileStrict(Q.select({ id: rebound.id }).pipe(Q.from(rebound)), sqlite)
decoder.decodeRows(viaCte.rendered, [{ id: 3 }])

const exact = Table.make("exact", { name: Column.text().pipe(Column.exactStringEquality) })
const exactRead = Projection.compileStrict(Q.select({ name: exact.name }).pipe(Q.from(exact)), sqlite)
const ordinary = Projection.compileStrict(Q.select({ name: a.name }).pipe(Q.from(a)), sqlite)
ordinary.decode(exactRead.rendered, { name: "Alice" })

const differentCodec = Projection.compileStrict(Q.select({ id: encoded.id }).pipe(Q.from(encoded)), sqlite)
// @ts-expect-error both output number, but one decoder expects a stored string
decoder.decode(differentCodec.rendered, { id: 3 })
const textJson = Table.make("stored_text", { data: Column.json(Schema.Struct({ count: Schema.NumberFromString })) })
const nativeJson = Table.make("stored_number", { data: Column.json(Schema.Struct({ count: Schema.Number })) })
const textDecoder = Projection.compileStrict(Q.select({ data: textJson.data }).pipe(Q.from(textJson)), sqlite)
const nativeDecoder = Projection.compileStrict(Q.select({ data: nativeJson.data }).pipe(Q.from(nativeJson)), sqlite)
// @ts-expect-error identical JSON output and SQL kind, incompatible stored member types
textDecoder.decodeRows(nativeDecoder.rendered, [])

const extra = Projection.compileStrict(Q.select({ id: a.id, name: a.name }).pipe(Q.from(a)), sqlite)
// @ts-expect-error structural row subtyping does not establish identical paths
decoder.decodeRows(extra.rendered, [])
const nested = Projection.compileStrict(Q.select({ data: { id: a.id } }).pipe(Q.from(a)), sqlite)
// @ts-expect-error paths include nesting, even if the leaf name matches
decoder.decode(nested.rendered, {})
const pg = Projection.compileStrict(read, Pg.Renderer.make())
// @ts-expect-error different driver dialect
decoder.decode(pg.rendered, { id: 1 })
const normalized = Projection.compileStrict(read, sqlite, { driverMode: "normalized" })
// @ts-expect-error normalized rows cannot be passed to a raw driver decoder
decoder.decode(normalized.rendered, { id: 1 })
// @ts-expect-error ordinary render results have no codec witness
decoder.decode(sqlite.render(read), { id: 1 })
// @ts-expect-error the decoder transport cannot change per invocation
decoder.decode(decoder.rendered, { id: 1 }, { driverMode: "normalized" })

const source = Symbol()
const target = Symbol()
const one = Projection.compileStrict(read, sqlite, { identity: source })
const two = Projection.compileStrict(read, sqlite, { identity: target })
// @ts-expect-error caller-supplied identities distinguish custom transports
one.decode(two.rendered, { id: 1 })
// @ts-expect-error source completeness is still required
Projection.compileStrict(Q.select({ id: a.id }), sqlite)
const statement = Statement.make({ id: a.id }, ({ id }) => Q.select({ id }))
// @ts-expect-error an unbound named parameter cannot be rendered
Projection.compileStrict(statement.plan, sqlite)
