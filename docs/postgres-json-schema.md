# Inspect PostgreSQL JSON Schema checks

Use `effect-qb/postgres/json-schema` to review what PostgreSQL can enforce before
installing a check. This optional module needs no database connection.
Ordinary `Pg.Column.checkJsonSchema()` calls keep their existing behavior and
skip the diagnostic traversal.

## Review the stored document

```ts
import * as Schema from "effect/Schema"
import { Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as JsonSchema from "effect-qb/postgres/json-schema"

const line = Schema.Struct({ quantity: Schema.NumberFromString }).pipe(
  Schema.encodeKeys({ quantity: "stored_quantity" })
)
const report = JsonSchema.derive(line)
const quantities = report.diagnostics.filter(d => d.code === "numberFromString")
// quantities[0]?.path is ["stored_quantity"]

const lines = Table.make("lines", {
  payload: Pg.Column.jsonb(line).pipe(Pg.Column.checkJsonSchema(report))
})
```

`report.schema` is the Draft 2020-12 document that automatic derivation uses,
including referenced definitions. Passing the report to the modifier pins that
document. For table-level checks, pass `report.schema` to
`Pg.Json.matchesSchema` or `Pg.Jsonb.matchesSchema`.

PostgreSQL sees a string at `stored_quantity`. It accepts `"abc"` and rejects
the JSON number `42`. Effect performs the conversion to a number on a whole-column
read. Use `Schema.FiniteFromString` to reject non-finite results in the decoder.
To restrict the spelling in the database, supply an explicit pattern.

Each diagnostic has a `code`, a `message`, a stored `path` and a list of union
`branches` from the outermost to the innermost alternative. Paths use keys,
zero-based tuple offsets and `"*"` for array items and record entries. An empty
path identifies the root. Recursive references stop at the first cycle on
each path.

## Require review before generating DDL

```ts
import * as Effect from "effect/Effect"

const measurements = Effect.gen(function*() {
  const codec = Schema.Struct({ label: Schema.String, value: Schema.Finite })
  const checked = yield* JsonSchema.deriveStrict(codec)
  return Table.make("measurements", {
    payload: Pg.Column.jsonb(codec).pipe(Pg.Column.checkJsonSchema(checked))
  })
})

const digits = JsonSchema.deriveStrict(line, {
  schema: {
    type: "object",
    required: ["stored_quantity"],
    properties: { stored_quantity: { type: "string", pattern: "^[0-9]+$" } }
  }
})
```

`deriveStrict` fails with a typed `JsonSchemaDerivationError`. Its `reason` is
`"lossy"` when diagnostics require review and `"unsupported"` when generation
failed. Inspect `diagnostics` and the original `cause` on generation errors.
The synchronous `derive` returns diagnostics for review and throws the same
error if generation fails.

Both functions accept an explicit `schema`, including `false`. This is your
assertion about the stored values. It bypasses conversion and inspection,
returns `source: "explicit"` and does not validate the document. The example
allows only one or more decimal digits, excluding signed and fractional values.

Diagnostics are conservative. A key rename is a transformation, and even a
filter with a generated constraint can need review. A custom predicate can
be omitted, a JavaScript regular expression can lose its flags, and JSON
Schema counts string length differently from JavaScript. An empty list gives
no guarantee that every accepted value decodes. Keep Effect validation at
the application boundary.

Install [pg_jsonschema](https://github.com/supabase/pg_jsonschema) before
creating the table. If it lives outside the migration connection's search
path, use `Pg.Column.checkJsonSchema({ ...report, extensionSchema: "extensions" })`
with the schema that contains the extension.
