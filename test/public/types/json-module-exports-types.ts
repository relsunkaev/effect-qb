import * as Schema from "effect/Schema"
import { Column, Json, Table } from "effect-qb"
import { Query as PgQuery } from "effect-qb"
import { Column as PgColumn, Jsonb } from "effect-qb/postgres"
import * as Pg from "effect-qb/postgres"

const payloadSchema = Schema.Struct({
  profile: Schema.Struct({
    address: Schema.Struct({
      city: Schema.String,
      postcode: Schema.NullOr(Schema.String)
    }),
    tags: Schema.Array(Schema.String)
  }),
  note: Schema.NullOr(Schema.String)
})

const jsonDocs = Table.make("json_docs", {
  id: Column.uuid().pipe(Column.primaryKey),
  payload: Column.json(payloadSchema)
})

const jsonbDocs = Table.make("jsonb_docs", {
  id: Column.uuid().pipe(Column.primaryKey),
  payload: PgColumn.jsonb(payloadSchema).pipe(Pg.Column.checkJsonSchema({ type: "object" }))
})

const schema = { type: "object" }
const jsonMatchesSchema = Pg.Json.matchesSchema(jsonDocs.payload, schema)
const jsonbMatchesSchema = Jsonb.matchesSchema(jsonbDocs.payload, schema, { extensionSchema: "extensions" })
Pg.Renderer.make().render(PgQuery.select({ valid: jsonMatchesSchema }).pipe(PgQuery.from(jsonDocs)))
Pg.Renderer.make().render(PgQuery.select({ valid: jsonbMatchesSchema }).pipe(PgQuery.from(jsonbDocs)))

Column.json(payloadSchema).pipe(Pg.Column.checkJsonSchema(schema), Column.nullable)
// @ts-expect-error column schema checks only accept json and jsonb
Column.text().pipe(Pg.Column.checkJsonSchema(schema))
// @ts-expect-error an explicit check name must be nonempty
Pg.Column.checkJsonSchema(schema, { name: "" })

// @ts-expect-error jsonb validation requires a jsonb expression
Jsonb.matchesSchema(jsonDocs.payload, schema)
// @ts-expect-error json validation requires a json expression
Pg.Json.matchesSchema(jsonbDocs.payload, schema)
// @ts-expect-error non-JSON columns cannot be checked against a JSON Schema
Pg.Json.matchesSchema(jsonDocs.id, schema)
// @ts-expect-error the portable JSON module has no pg_jsonschema predicate
Json.matchesSchema

const cityText = jsonDocs.payload.pipe(
  Json.key("profile"),
  Json.key("address"),
  Json.key("city"),
  Json.text
)

const jsonbCityText = jsonbDocs.payload.pipe(
  Jsonb.key("profile"),
  Jsonb.key("address"),
  Jsonb.key("city"),
  Jsonb.text
)

const missingRequiredCity = jsonbDocs.payload.pipe(
  Jsonb.key("profile"),
  Jsonb.key("address"),
  Jsonb.key("city"),
  Jsonb.delete
)

// @ts-expect-error shared JSON path helpers are exported from effect-qb/Json
Pg.Json.key("profile")
// @ts-expect-error Json.path has been replaced by successive Json.key/Json.index pipes
Json.path(Json.key("profile"))
// @ts-expect-error Jsonb.path has been replaced by successive Jsonb.key/Jsonb.index pipes
Jsonb.path(Jsonb.key("profile"))
// @ts-expect-error Json.asText was removed; use Json.text
Json.asText
// @ts-expect-error Jsonb.asText was removed; use Jsonb.text
Jsonb.asText

PgQuery.update(jsonbDocs, {
  // @ts-expect-error jsonb update values must still satisfy the target column schema
  payload: missingRequiredCity
})

void cityText
void jsonbCityText
