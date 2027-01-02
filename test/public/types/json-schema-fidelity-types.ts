import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { Column, Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sqlite from "effect-qb/sqlite"
import * as JsonSchema from "effect-qb/postgres/json-schema"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T

const codec = Schema.Struct({ quantity: Schema.NumberFromString }).pipe(
  Schema.encodeKeys({ quantity: "stored_quantity" })
)
const report = JsonSchema.derive(codec)
type Draft = Expect<Equal<typeof report.schema.$schema, "https://json-schema.org/draft/2020-12/schema">>
type Diagnostics = Expect<Equal<typeof report.diagnostics, readonly JsonSchema.Diagnostic[]>>
type Paths = Expect<Equal<JsonSchema.Diagnostic["path"], readonly (string | number)[]>>
const strict = JsonSchema.deriveStrict(codec)
type Failure = Expect<Equal<Effect.Error<typeof strict>, JsonSchema.JsonSchemaDerivationError>>
type Success = Expect<Equal<Effect.Success<typeof strict>, JsonSchema.Derived>>
type Report = Expect<Effect.Success<typeof strict> extends JsonSchema.Report ? true : false>
const checked = Effect.gen(function*() {
  const approved = yield* JsonSchema.deriveStrict(codec, { schema: { type: "object" } })
  return Column.json(codec).pipe(Pg.Column.checkJsonSchema(approved))
})
declare const column: Effect.Success<typeof checked>
const lines = Table.make("lines", {
  data: column,
  optional: Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema(report), Column.nullable)
})
type Payload = { readonly quantity: number }
type Insert = Expect<Equal<Table.InsertOf<typeof lines>["data"], Payload>>
type Update = Expect<Equal<Table.UpdateOf<typeof lines>["optional"], Payload | null | undefined>>
type Stored = Expect<Equal<Scalar.RuntimeOf<typeof lines.data.stored_quantity>, string>>
const valid = Pg.Jsonb.matchesSchema(lines.optional, report.schema)
const query = Query.select({ valid }).pipe(Query.from(lines))
type Nullable = Expect<Equal<Query.ResultRow<typeof query>["valid"], boolean | null>>

// @ts-expect-error inspection needs an Effect schema
JsonSchema.derive({ type: "string" })
// @ts-expect-error an override must be a document or a boolean
JsonSchema.deriveStrict(codec, { schema: "string" })
// @ts-expect-error resolve the Effect before installing a check
Pg.Column.checkJsonSchema(strict)
// @ts-expect-error supplying a report still requires a JSON column
Column.text().pipe(Pg.Column.checkJsonSchema(report))
// @ts-expect-error the storage kind still has to match
Pg.Json.matchesSchema(lines.optional, report.schema)
// @ts-expect-error a PostgreSQL check still restricts table DDL
Sqlite.Renderer.make().render(Query.createTable(lines))
// @ts-expect-error the JSON path uses the stored property name
lines.data.quantity
// @ts-expect-error insert values use the application's decoded type
const invalid: Table.InsertOf<typeof lines> = { data: { quantity: "4" } }


const reviewed = JsonSchema.review(report)
const noOverride = JsonSchema.deriveStrict(codec, {})
type NoOverride = Expect<Equal<Effect.Success<typeof noOverride>, JsonSchema.Derived>>
JsonSchema.review(JsonSchema.derive(codec, {}))
const reviewedColumn = Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema(reviewed), Column.nullable, Column.unique)
const explicit = Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema({ schema: false }))
const automatic = Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema())
const unchecked = Pg.Column.jsonb(codec)
type FromDerived = Expect<Equal<JsonSchema.ProvenanceOf<typeof lines.optional>, "derived">>
type FromOverride = Expect<Equal<JsonSchema.ProvenanceOf<typeof lines.data>, "explicit">>
type FromReviewed = Expect<Equal<JsonSchema.ProvenanceOf<typeof reviewedColumn>, "reviewed">>
type FromExplicit = Expect<Equal<JsonSchema.ProvenanceOf<typeof explicit>, "explicit">>
type FromAutomatic = Expect<Equal<JsonSchema.ProvenanceOf<typeof automatic>, "derived">>
type NoChecks = Expect<Equal<JsonSchema.ProvenanceOf<typeof unchecked>, never>>
// @ts-expect-error a derived check alone is not a reviewed check
const needsReview: JsonSchema.ProvenanceOf<typeof reviewedColumn> = automatic.metadata.checks[0].source
// @ts-expect-error an explicit override cannot be reviewed as a derived report
JsonSchema.review(JsonSchema.derive(codec, { schema: false }))
