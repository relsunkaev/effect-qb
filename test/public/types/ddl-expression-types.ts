import { Cast, Check, Column as C, Function as F, Query as Q, Statement, Table as T, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as My from "effect-qb/mysql"
import * as Lite from "effect-qb/sqlite"
import * as Vector from "effect-qb/postgres/vector"
import * as Schema from "effect/Schema"
import type { TableOptionSpec } from "effect-qb/postgres/metadata"

const other = T.make("other", { n: C.int() })
const n = Q.column("n", Type.int())
const one = Q.literal(1)
const scalar = Q.scalar(Q.select({ one }))
declare const parameter: Statement.Parameter<"n", typeof other.n>

// DEFAULT expressions are independent of parameters, rows and query scopes.
C.int().pipe(C.default(one))
Pg.Column.timestamptz().pipe(C.default(Pg.Function.now()))
// @ts-expect-error Defaults cannot read bound columns.
C.int().pipe(C.default(other.n))
// @ts-expect-error Unqualified columns are row references too.
C.int().pipe(C.default(n))
// @ts-expect-error DDL cannot bind a parameter inside an operator.
C.int().pipe(C.default(Q.add(parameter, 1)))
// @ts-expect-error A default is not an aggregate query.
C.bigint().pipe(C.default(Q.count(1)))
// @ts-expect-error Scalar subqueries cannot be used in defaults.
C.int().pipe(C.default(scalar))
// @ts-expect-error Wrapping a subquery cannot hide it.
C.int().pipe(C.default(F.coalesce(scalar, 0)))

// @ts-expect-error the default cannot produce SQL NULL for a required field
C.int().pipe(C.default(Q.literal(null)))
C.int().pipe(C.nullable, C.default(Q.literal(null)))
// @ts-expect-error a generated expression and a default are mutually exclusive
C.int().pipe(C.default(one), C.generated(one))

// Generated expressions see the completed field map.
T.make("example", { total: C.int().pipe(C.generated(Q.add(n, 1))), n: C.int() })
// @ts-expect-error The field belongs to another table.
T.make("example", { total: C.int().pipe(C.generated(other.n)), n: C.int() })
// @ts-expect-error Missing local field even through a modifier.
T.make("example", { total: C.int().pipe(C.generated(F.coalesce(n, 0)), C.nullable) })
// @ts-expect-error Generated expressions cannot aggregate rows.
C.int().pipe(C.nullable, C.generated(Q.max(other.n)))
// @ts-expect-error Generated columns cannot run a subquery.
C.int().pipe(C.generated(scalar))
// @ts-expect-error Statement parameters do not belong in DDL.
C.int().pipe(C.generated(parameter))
// @ts-expect-error Stored expressions require immutable functions.
Pg.Column.timestamptz().pipe(C.generated(Pg.Function.now()))
// @ts-expect-error A generated column cannot depend on itself.
T.make("example", { n: C.int().pipe(C.generated(n)) })
// @ts-expect-error The cycle goes through a different field.
T.make("example", { n: C.int().pipe(C.generated(Q.column("m", Type.int()))), m: C.int().pipe(C.generated(n)) })
const chain = T.make("chain", {
  n: C.int(),
  m: C.int().pipe(C.generated(Q.add(n, 1)), C.unique),
  k: C.int().pipe(C.generated(Q.add(Q.column("m", Type.int()), 1)))
})
const create = Q.createTable(chain)
Lite.Renderer.make().render(create)
My.Renderer.make().render(create)
// @ts-expect-error PostgreSQL forbids any generated-to-generated dependency.
Pg.Renderer.make().render(create)

// Raw CHECK and typed CHECK share the same row and predicate contract.
const table = T.make("example", { n: C.int(), flag: C.boolean().pipe(C.nullable) })
// Catalog pulls spell portable integer columns with native PostgreSQL witnesses.
const pulled = Q.gt(Q.column("n", Pg.Type.int4()), 0)
table.pipe(T.option({ kind: "check", name: "pulled_check", predicate: pulled }))
table.pipe(T.option({ kind: "index", name: "pulled_index", columns: ["n"], predicate: pulled }))
// @ts-expect-error native aliases do not erase an incompatible storage family
T.make("wrong", { n: C.text() }).pipe(T.option({ kind: "check", name: "bad_type", predicate: pulled }))
const validRaw: TableOptionSpec = { kind: "check", name: "enabled", predicate: table.flag }
// @ts-expect-error the raw catalog type must not hide a non-Boolean predicate
const invalidRaw: TableOptionSpec = { kind: "check", name: "wrong", predicate: one }
table.pipe(T.option(validRaw))
table.pipe(T.option({ kind: "check", name: "enabled", predicate: table.flag }))
table.pipe(T.option({ kind: "check", name: "positive", predicate: Q.gt(n, 0) }))
// @ts-expect-error The result must be a SQL Boolean.
table.pipe(T.option({ kind: "check", name: "num", predicate: one }))
// @ts-expect-error CHECK must use the same row.
table.pipe(T.option({ kind: "check", name: "foreign", predicate: Q.gt(other.n, 0) }))
// @ts-expect-error CHECK cannot contain subqueries.
table.pipe(T.option({ kind: "check", name: "subquery", predicate: Q.eq(scalar, 1) }))
// @ts-expect-error CHECK cannot aggregate rows.
table.pipe(T.option({ kind: "check", name: "aggregate", predicate: Q.gt(Q.count(1), 0) }))
// @ts-expect-error A schema constraint cannot bind a statement parameter.
table.pipe(T.option({ kind: "check", name: "params", predicate: Q.eq(parameter, 1) }))
// @ts-expect-error The typed helper checks local field names too.
table.pipe(Check.make("bad", Q.eq(Q.column("absent", Type.int()), 1)))
table.pipe(Check.make("valid", t => Q.gt(t.n, 1)))

// The optional order witness rejects MySQL forward references at the renderer.
const fields = { n: C.int(), k: C.int().pipe(C.generated(Q.column("m", Type.int()))), m: C.int().pipe(C.generated(n)) }
const forward = Q.createTable(T.make("forward", T.orderedFields(fields, ["n", "k", "m"])))
Lite.Renderer.make().render(forward)
// @ts-expect-error MySQL evaluates generated fields in declaration order.
My.Renderer.make().render(forward)
// @ts-expect-error the supplied order must cover all the fields
T.orderedFields(fields, ["n", "k"])
// @ts-expect-error ordered fields cannot repeat
T.orderedFields(fields, ["n", "k", "k", "m"])
// @ts-expect-error only fields in the declaration may appear
T.orderedFields(fields, ["n", "wrong", "m"])

const generatedText = C.text().pipe(C.generated(Q.column("source", Type.text())))
const laterText = Q.createTable(T.make("later_text", T.orderedFields({
  copy: generatedText, source: C.text().pipe(C.default(Q.literal("initial")))
}, ["copy", "source"])))
Lite.Compiler.compile(laterText)
Pg.Compiler.compile(laterText)
// @ts-expect-error MySQL text defaults are expressions, even for literals
My.Compiler.compile(laterText)
My.Compiler.compile(Q.createTable(T.make("earlier", T.orderedFields({
  source: C.text().pipe(C.default(Q.literal("initial"))), copy: generatedText
}, ["source", "copy"]))))
My.Compiler.compile(Q.createTable(T.make("literal", T.orderedFields({
  copy: C.int().pipe(C.generated(n)), n: C.int().pipe(C.default(one))
}, ["copy", "n"]))))

const mysqlDefault = Q.createTable(T.make("defaults", { n: C.int(), m: C.int().pipe(My.Column.default(Q.add(n, 1)), C.nullable) }))
My.Compiler.compile(mysqlDefault)
// @ts-expect-error only MySQL supports row-dependent column defaults
Pg.Compiler.compile(mysqlDefault)
// @ts-expect-error SQLite defaults cannot read another column
Lite.Compiler.compile(mysqlDefault)
// @ts-expect-error the column must exist in the target table
T.make("defaults", { m: C.int().pipe(My.Column.default(n)) })
// @ts-expect-error defaults cannot read the column they are defining
T.make("defaults", { n: C.int().pipe(My.Column.default(n)) })

const namespace = T.make("example", { n: C.int() }, "archive")
// @ts-expect-error another schema cannot supply a generated field
T.make("example", { n: C.int(), m: C.int().pipe(C.generated(namespace.n)) })
// @ts-expect-error another schema cannot supply a check constraint
table.pipe(Check.make("foreign", Q.gt(namespace.n, 1)))
T.make("example", { n: C.int(), m: C.int().pipe(C.generated(namespace.n)) }, "archive")
// @ts-expect-error unqualified field storage has to match
T.make("example", { n: C.text(), m: C.int().pipe(C.generated(n)) })
// @ts-expect-error a window result cannot become a default
C.int().pipe(C.default(Q.lag(Q.literal(1), { spec: { orderBy: [{ value: one }] } })))
// @ts-expect-error a window result cannot become a generated field
C.int().pipe(C.generated(Q.lag(Q.literal(1), { spec: { orderBy: [{ value: one }] } })))

// Replacement preserves the latest dependency set and removes stale requirements.
const fresh = "fc2b5c3b-3612-4342-8752-c48b804a6267"
const replaced = C.uuid().pipe(C.default(Pg.Function.uuidGenerateV4()), C.default(Q.literal(fresh)))
Lite.Compiler.compile(Q.createTable(T.make("replaced", { id: replaced })))
const replacedRowDefault = C.int().pipe(My.Column.default(n), C.default(one))
Pg.Compiler.compile(Q.createTable(T.make("replaced", { m: replacedRowDefault })))
const newDependency = C.int().pipe(C.default(one), My.Column.default(n))
// @ts-expect-error the latest default reads n, so n must exist
T.make("latest", { m: newDependency })

declare const flag: boolean
// @ts-expect-error the whole union must be row independent
C.int().pipe(C.default(flag ? one : n))
// @ts-expect-error only one branch supplies the right field owner
T.make("example", { n: C.int(), m: C.int().pipe(C.generated(flag ? n : other.n)) })

// Catalog pulls give extension defaults an explicit SQL cast with no source codec.
const embedding = Vector.make("select").column()
const target = Pg.Type.custom('"select".vector')
const serialized = Q.literal("[1,2,3]")
const pulledDefault = serialized.pipe(Cast.to(target))
const embeddings = T.make("embeddings", {
  flexible: embedding.pipe(C.nullable, C.default(pulledDefault)),
  required: embedding.pipe(C.default(pulledDefault))
})
Pg.Compiler.compile(Q.createTable(embeddings))
const row: T.InsertOf<typeof embeddings> = { flexible: [1, 2, 3] }
// @ts-expect-error the default must not widen the column's input to its wire format
const badRow: T.InsertOf<typeof embeddings> = { flexible: "[1,2,3]" }
// @ts-expect-error a serialized string by itself has no matching SQL cast
embedding.pipe(C.nullable, C.default(serialized))
// @ts-expect-error an identically named type in another installation is different
embedding.pipe(C.nullable, C.default(serialized.pipe(Cast.to(Pg.Type.custom("other.vector")))))
// @ts-expect-error the SQL type of a cast does not prove a NOT NULL value
embedding.pipe(C.default(Q.literal(null).pipe(Cast.to(target))))
const incompatible = Pg.Type.define({ name: '"select".vector', schema: Schema.Number })
const typed = Q.literal(3).pipe(Cast.to(incompatible))
// @ts-expect-error an explicit source codec has to match the target's stored shape
embedding.pipe(C.default(typed))
