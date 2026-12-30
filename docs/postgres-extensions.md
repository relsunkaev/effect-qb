# PostgreSQL extensions

Import each module directly. Your application chooses which modules to load
and your migrations choose which extensions to install. Importing a module
never changes the database.

| Goal | Import from | Required database extension |
| --- | --- | --- |
| [Find similar vectors](postgres-vector.md) | `effect-qb/postgres/vector` | `vector` (pgvector) |
| [Rank text search results](postgres-full-text.md) | `effect-qb/postgres/full-text` | Built into PostgreSQL |
| [Find nearby locations](postgres-postgis.md) | `effect-qb/postgres/postgis` | `postgis` |
| [Filter a hierarchy](postgres-ltree.md) | `effect-qb/postgres/ltree` | `ltree` |
| [Update key-value pairs](postgres-hstore.md) | `effect-qb/postgres/hstore` | `hstore` |
| [Compare text ignoring case](postgres-citext.md) | `effect-qb/postgres/citext` | `citext` |
| [Search by similarity](#search-by-similarity) | `effect-qb/postgres/trigram` | `pg_trgm` |

For an extension installed outside PostgreSQL’s `search_path`, pass its
schema to the module’s `make` function. Full-text search takes a text search
configuration such as `"english"` instead.

## Pull an existing schema

`effectdb pull` imports the modules required by the columns in each schema
file. A column of type `tools.vector(3)` becomes `Vector.make("tools").column(3)`.
For PostGIS, the generated column keeps the shape and coordinate system
through `Pg.Column.ddlType`. Extension arrays retain their declared dimensions
and allow null elements. PostgreSQL does not enforce the declared array rank.

Pass the schema name to `make` exactly as it appears in the PostgreSQL catalog.
For example, `Vector.make('My.Tools "Box"').column(3)` renders
`"My.Tools ""Box""".vector(3)`. Pull generates the same call and keeps the
schema on vector index operator classes. PostgreSQL also requires quotes
around keywords such as `select`, which `make` adds automatically.

Pull checks the type's extension membership before choosing a codec. Unknown
types use custom columns. A trigram index on ordinary text needs no special
column import.

Keep your existing import aliases. If you already use `Pg` for
`effect-qb/postgres/trigram`, pull can import `effect-qb/postgres` as `Pg_2`.
Later pulls reuse that name and leave your trigram calls alone.

Preview the file changes, apply them, then check for drift against the same
database with these commands.

```sh
effectdb pull --dry-run
effectdb pull
effectdb push --dry-run
```

The final command should report `planned changes: none` for an unchanged schema.

## Search by similarity

Install `pg_trgm` in your database through a migration. Import its query
helpers only where you need them.

```ts
import { Column, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Trigram from "effect-qb/postgres/trigram"

const books = Table.make("books", {
  id: Column.int(),
  title: Column.text()
})

const search = (term: string) =>
  Query.select({
    id: books.id,
    title: books.title,
    score: Trigram.similarity(books.title, term)
  }).pipe(
    Query.from(books),
    Query.where(Trigram.matches(books.title, term)),
    Query.orderBy(Trigram.distance(books.title, term)),
    Query.limit(10)
  )

const query = search("southern")
const { sql, params } = Pg.Renderer.make().render(query)
const required = Query.analyze(query).extensions // ["pg_trgm"]
```

The default helpers rely on PostgreSQL's `search_path`, the schemas it searches
for unqualified names. If you installed `pg_trgm` in a different schema, use
`const trgm = Trigram.make("extensions")` and call `trgm.similarity` and the
other helpers. This qualifies both functions and operators.

| Comparison | Score | Threshold predicate | Distance |
| --- | --- | --- | --- |
| Entire strings | `similarity` | `matches` | `distance` |
| Best extent in the second string | `wordSimilarity` | `wordMatches` | `wordDistance` |
| Whole words in the second string | `strictWordSimilarity` | `strictWordMatches` | `strictWordDistance` |

For the word variants, pass the search term first and the text to search
second. Use `wordMatchedBy`, `strictWordMatchedBy`, `reverseWordDistance`
or `reverseStrictWordDistance` when the indexed text belongs on the left.
Each comparison takes two text arguments. If either argument is SQL
`NULL`, PostgreSQL returns `NULL`. The result type reflects nullable columns
and optional joins. `showTrigrams(books.title)` returns the array of trigrams
PostgreSQL extracts from a title.

## Describe your own SQL operations

Use the same public builders as the trigram module. This example defines
typed calls for a PostgreSQL function, an operator and an aggregate. The
SQL objects must already exist when the database executes the query.

```ts
const similarity = Pg.Function.define({
  extension: "pg_trgm",
  readOnly: true,
  name: "similarity",
  parameters: [Type.text(), Type.text()],
  returns: Pg.Type.float4(),
  nullability: "propagate"
})
const matches = Pg.Operator.binary({
  extension: "pg_trgm",
  readOnly: true,
  operator: "%",
  left: Type.text(),
  right: Type.text(),
  result: Pg.Type.bool(),
  nullability: "propagate"
})
const best = Pg.Function.defineAggregate({
  name: "max",
  readOnly: true,
  parameters: [Pg.Type.float4()],
  returns: Pg.Type.float4()
})

const top = Query.select({ score: best(similarity(books.title, "sea")) }).pipe(
  Query.from(books),
  Query.where(matches(books.title, "sea"))
)
type Top = Query.ResultRow<typeof top> // { readonly score: number | null }
```

- Supply `schema` separately from a function name or operator. Identifiers
  are quoted, operator tokens are validated and literal inputs are bound as
  parameters cast to the declared SQL type.
- Use `extension` for the installed extension name. Query analysis includes
  the requirement without opening a connection.
- By default, analysis treats custom functions, operators and aggregates
  as opaque. `Executor.readOnly` rejects them before execution. Set
  `readOnly: true` only when you know the installed operation cannot write.
  The supplied trigram helpers make this assertion. Nested calls are checked
  separately.
- The default `nullability: "maybe"` permits a null result, including an
  aggregate over zero rows. Choose `"never"` for a guaranteed non-null
  result. Choose `"propagate"` only for scalar functions and operators that
  return null exactly when at least one argument is null.
- An empty parameter list renders `fn()` for a function and `fn(*)` for an
  aggregate. Result types and nullability are declarations you make about
  the installed operation.

## Declare a specific installation

Use `Pg.Extension.install` to describe the version and schema you deploy.
The call creates a local descriptor. It never connects to PostgreSQL or
changes the database. For example, a project tested against `pg_trgm` 1.6
can declare the overload and its index class together.

```ts
const trgm = Pg.Extension.install({ name: "pg_trgm", schema: "search", version: "1.6" })
const score = Pg.Function.define({
  ...trgm.declaration,
  name: "similarity",
  parameters: [Type.text(), Type.text()],
  returns: Pg.Type.float4(),
  supportedVersions: ["1.6"],
  volatility: "immutable",
  readOnly: true
})
const textOps = trgm.operatorClass({ name: "gin_trgm_ops", method: "gin", input: Type.text() })
```

`supportedVersions` compares labels exactly. Use the same declaration for
`Pg.Operator.binary` and `Pg.Function.defineAggregate`. For extensions that provide
types, call `.type({ name, schema })` on the installation to qualify a local
name and retain the owner and version. An operator class can also accept a built-in type, as above.

A scalar call cannot represent a set-returning overload. Declare volatility
when you know it. Generated columns and index expressions require immutable
functions. For example, `Trigram.matches` depends on a session threshold,
while `Trigram.similarity` is immutable.

## Map a PostgreSQL type to an Effect value

`Pg.Type.define` connects a type name with an Effect codec. Use the same
definition for columns, casts and operation signatures. Here PostgreSQL
stores numeric keys in text form and the application works with numbers.

```ts
import * as Schema from "effect/Schema"
import { Cast } from "effect-qb"

const key = Pg.Type.define({
  name: "pg_catalog.text",
  schema: Schema.NumberFromString
})
const keys = Table.make("keys", { id: key.column() })
const write = Query.insert(keys, { id: 42 })
const stored = Pg.Renderer.make().render(write).params // ["42"]

const read = Query.select({ id: keys.id, other: Cast.to("13", key) }).pipe(
  Query.from(keys)
)
type Row = Query.ResultRow<typeof read> // { readonly id: number, readonly other: number }
```

The `name` in `Pg.Type.define` is a SQL type name. Use `token`, `search.token`
or SQL quoting such as `'"My.Tools"."Token"'`. For extension-provided
types, set `extension` on the definition. The codec
decodes the value returned by the driver and encodes application values on
write. Use `driverValueMapping` for driver-specific transport conversions.

Use `Pg.Type.checked` when you know the SQL family, supported casts and
comparison group. A built-in witness such as `Type.text()` supplies all three.
The encoded side of `schema` must fit the stored value. The optional `wire`
codec maps between that stored value and the driver's representation.

```ts
const externalId = Pg.Type.checked({
  name: "app.external_id",
  schema: Schema.NumberFromString,
  storage: Type.text(),
  wire: Schema.String
})
```

Here the application uses a number and PostgreSQL stores text. For your own
SQL family, supply `family`, `runtime`, `compareGroup`, `castTargets` and
`traits` as the storage descriptor. Every `implicitTargets` entry must also
appear in `castTargets`. The database still determines which operations
the installed type implements.
