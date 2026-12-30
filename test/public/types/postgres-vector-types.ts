import { Cast, Column, Query, Statement, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Vector from "effect-qb/postgres/vector"
import * as My from "effect-qb/mysql"
import * as Sq from "effect-qb/sqlite"

const quoted = Vector.make('My.Tools "Box"')
const quotedType: '"My.Tools ""Box""".vector' = quoted.type().kind
const quotedClass: '"My.Tools ""Box""".vector_cosine_ops' = quoted.operatorClass.cosine
const keyword: '"select".vector' = Vector.make("select").type().kind
declare const tenant: `tenant_${string}`
const tenantType = Vector.make(tenant).type()
const tenantTypes: (typeof tenantType.kind)[] = ["tenant_1.vector", '"tenant_A".vector']
const plain = Table.make("other", { value: Vector.make('my.tools "Box"').column(3) })
// @ts-expect-error Quoted installation schemas preserve case.
quoted.l2Distance(plain.value, [1, 2, 3])
void [quotedType, quotedClass, keyword, tenantTypes]

const vec = Vector.make("search")
const docs = Table.make("documents", {
  id: Column.int(),
  embedding: vec.column(3).pipe(Pg.Column.index({ method: "hnsw", operatorClass: vec.operatorClass.cosine })),
  optional: vec.column(3).pipe(Column.nullable),
  other: vec.column(2)
})
const cosine = vec.cosineDistance(docs.embedding, [1, 2, 3])
const nearest = Query.select({
  embedding: docs.embedding,
  cosine,
  l1: vec.l1Distance(docs.optional, docs.embedding),
  l2: vec.l2Distance(docs.embedding, null),
  product: vec.innerProduct([1, 0, 0], docs.embedding),
  negative: vec.negativeInnerProduct(docs.embedding, docs.embedding),
  cast: Cast.to("[1,2,3]", vec.type())
}).pipe(Query.from(docs), Query.orderBy(cosine), Query.limit(4))
Pg.Renderer.make().render(nearest)

declare const row: Query.ResultRow<typeof nearest>
const vector: readonly number[] = row.embedding
const distance: number = row.cosine
const report = Query.select({ scores: Pg.Jsonb.buildObject({ cosine }) }).pipe(Query.from(docs))
declare const item: Query.ResultRow<typeof report>
const stored: number | "NaN" | "Infinity" | "-Infinity" = item.scores.cosine
// @ts-expect-error PostgreSQL stringifies non-finite scores inside JSON.
const finiteOnly: number = item.scores.cosine
const absent: null = row.l2
const product: number = row.product
const cast: readonly number[] = row.cast
const namedClass: "search.vector_cosine_ops" = vec.operatorClass.cosine
const localClass: "vector_l2_ops" = Vector.operatorClass.l2
const bind = Pg.Compiler.compile(Statement.make({ target: docs.embedding }, ({ target }) =>
  Query.select({ d: vec.l2Distance(docs.embedding, target) }).pipe(Query.from(docs))))
bind.bind({ target: [1, 2, 3] })
const insert = (embedding: readonly number[]) => Query.insert(docs, { id: 1, embedding, other: [1, 2] })
const dynamic = (embedding: readonly number[]) => vec.l2Distance(docs.embedding, embedding)
const flexible = Table.make("flexible", { item: Vector.column() })
Vector.l2Distance(flexible.item, [1, 2, 3])
// @ts-expect-error Distance to a nullable embedding can be SQL NULL.
const required: number = row.l1
// @ts-expect-error Exact distances between required operands cannot be SQL NULL.
const missing: typeof row.cosine = null
// @ts-expect-error A PostgreSQL-only operator cannot render on MySQL.
My.Renderer.make().render(nearest)
// @ts-expect-error Even operations on literals are PostgreSQL-only.
Sq.Renderer.make().render(Query.select({ d: Vector.l2Distance([1], [2]) }))
// @ts-expect-error The columns referenced by a distance must be in scope.
Pg.Renderer.make().render(Query.select({ cosine }))
// @ts-expect-error A non-vector SQL expression cannot be passed as a vector.
vec.l2Distance(docs.id, [1, 2, 3])
// @ts-expect-error Distinct installation schemas are not interchangeable.
Vector.innerProduct(docs.embedding, [1, 2, 3])
// @ts-expect-error A prepared target takes a list of numbers.
bind.bind({ target: "[1,2,3]" })
// @ts-expect-error Insert the decoded array instead of the wire representation.
Query.insert(docs, { id: 1, embedding: "[1,2,3]", other: [1, 2] })
// @ts-expect-error Inputs must be numbers.
vec.l1Distance(docs.embedding, ["1", 2, 3])
// @ts-expect-error A vector requires at least one coordinate.
Vector.column(0)
// @ts-expect-error Vector dimensions are integers.
Vector.column(2.5)
// @ts-expect-error The two columns have different declared lengths.
vec.l2Distance(docs.embedding, docs.other)
// @ts-expect-error The query embedding has the wrong length.
vec.negativeInnerProduct(docs.embedding, [1, 2])
// @ts-expect-error Two literal vectors of different sizes cannot be compared.
Vector.l1Distance([1, 2], [1])
// @ts-expect-error Literal operands need at least one coordinate.
Vector.l2Distance([], [])
// @ts-expect-error Use make() when relying on the search path.
Vector.make("")
void [vector, distance, absent, product, cast, namedClass, localClass, insert, dynamic, required, missing]
