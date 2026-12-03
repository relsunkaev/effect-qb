import * as Schema from "effect/Schema"
import { Column, Json, Query, Scalar, Table } from "effect-qb"
import { Column as PgColumn, Executor as PgExecutor, Json as PgJson, Jsonb } from "effect-qb/postgres"
import { Executor as MyExecutor } from "effect-qb/mysql"
import { Executor as SqExecutor } from "effect-qb/sqlite"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T

const docs = Table.make("metadata_docs", {
  id: Column.text(),
  payload: Column.json(Schema.Struct({ tags: Schema.Array(Schema.String) }))
})
const tags = docs.payload.tags
const tagsExist = tags.pipe(Json.pathExists)
const tagsExistDirect = Json.pathExists(tags)
const tagsExistByFocus = docs.payload.pipe(Json.pathExists(Json.key("tags")))
const paths = Table.make("metadata_paths", { path: Column.text() })
const tagsExistByExpression = Json.pathExists(docs.payload, paths.path)
type AccessPredicate = Assert<Equal<typeof tagsExist, typeof tagsExistDirect>>
type AccessPredicateDialect = Assert<Equal<typeof tagsExist[Scalar.TypeId]["dialect"], "standard">>
type FocusPredicateDialect = Assert<Equal<typeof tagsExistByFocus[Scalar.TypeId]["dialect"], "standard">>
// @ts-expect-error an expression tied to a table cannot be treated as a constant
const constant: Scalar.Scalar<boolean, Scalar.DbTypeOf<typeof tagsExist>> = tagsExist
const existence = Query.select({ tagsExist, tagsExistDirect, tagsExistByFocus }).pipe(Query.from(docs))
SqExecutor.make().execute(existence)
// @ts-expect-error neither a bare document nor an ordinary path string expression is a property-path accessor
Json.pathExists(docs.payload)
// @ts-expect-error an explicit path expression retains its referenced table
SqExecutor.make().execute(Query.select({ tagsExistByExpression }).pipe(Query.from(docs)))
const postgresDocs = Table.make("metadata_postgres_docs", {
  data: PgColumn.jsonb(Schema.Struct({ tags: Schema.Array(Schema.String) })).pipe(Column.nullable)
})
const postgresTags = postgresDocs.data.tags
const nativeExists = postgresTags.pipe(Jsonb.pathExists)
const nativeExistsDirect = Jsonb.pathExists(postgresTags)
const nullableExists = Json.pathExists(postgresDocs.data, Json.key("tags"))
const nullablePlan = Query.select({ nativeExists, nullableExists }).pipe(Query.from(postgresDocs))
type NativeAccessMatchesDirect = Assert<Equal<typeof nativeExists, typeof nativeExistsDirect>>
type NativeNullable = Assert<Equal<Query.ResultRow<typeof nullablePlan>["nativeExists"], boolean | null>>
type PortableNullable = Assert<Equal<Query.ResultRow<typeof nullablePlan>["nullableExists"], boolean | null>>
const match = PgJson.pathMatch(docs.payload, paths.path)
type MatchDialect = Assert<Equal<typeof match[Scalar.TypeId]["dialect"], "postgres">>
type MatchDependencies = Assert<Equal<Scalar.DependenciesOf<typeof match>, "metadata_docs" | "metadata_paths">>
Query.where(match)
// @ts-expect-error the path must be explicit when using a bare JSONB expression
Jsonb.pathExists(postgresDocs.data)
// @ts-expect-error SQL path expressions need the two-argument form
Jsonb.pathExists(paths.path)
// @ts-expect-error nullable path predicates still retain their table dependencies
PgExecutor.make().execute(Query.select({ nativeExists }))

const size = Json.length(tags)
const object = Json.buildObject({ id: docs.id, source: "fixture" })
const array = Json.buildArray(docs.id, "fixture")
type SizeDialect = Assert<Equal<typeof size[Scalar.TypeId]["dialect"], "standard">>
type ObjectDialect = Assert<Equal<typeof object[Scalar.TypeId]["dialect"], "standard">>
type ArrayDialect = Assert<Equal<typeof array[Scalar.TypeId]["dialect"], "standard">>

const plan = Query.select({ size, object, array }).pipe(Query.from(docs))
const complete: Query.CompletePlan<typeof plan> = plan
PgExecutor.make().execute(complete)
MyExecutor.make().execute(complete)
SqExecutor.make().execute(complete)

// @ts-expect-error JSON construction must not discard its referenced table
SqExecutor.make().execute(Query.select({ object }))
// @ts-expect-error JSON arrays must not discard their referenced table
SqExecutor.make().execute(Query.select({ array }))
// @ts-expect-error JSON length must not discard its referenced table
SqExecutor.make().execute(Query.select({ size }))
