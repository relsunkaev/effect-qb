# Nearest neighbors with pgvector

Install the `vector` extension in a migration. This example uses the
`extensions` schema. If the extension is on the search path, import the same
helpers directly from `effect-qb/postgres/vector` and omit `make`.

```ts
import { Column, Query, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Vector from "effect-qb/postgres/vector"

const vec = Vector.make("extensions")
const documents = Table.make("documents", {
  id: Column.int().pipe(Column.primaryKey),
  embedding: vec.column(3).pipe(Pg.Column.index({
    method: "hnsw",
    operatorClass: vec.operatorClass.cosine
  }))
})

const insert = Query.insert(documents, { id: 1, embedding: [1, 0, 0] })
const nearest = (target: readonly number[]) => {
  const distance = vec.cosineDistance(documents.embedding, target)
  return Query.select({ id: documents.id, distance }).pipe(
    Query.from(documents),
    Query.orderBy(distance),
    Query.limit(10)
  )
}
const query = nearest([1, 0, 0])
const { sql, params } = Pg.Renderer.make().render(query)
type Match = Query.ResultRow<typeof query>
```

Use `column(3)` for a fixed dimension or `column()` for mixed lengths. The
codec binds numeric arrays as text and decodes selected vectors back to
`readonly number[]`. A vector needs 1 to 16,000 finite single-precision
coordinates. Fixed columns also check their length on writes and prepared
bindings. TypeScript rejects distance comparisons between known incompatible
dimensions. Arrays with a dynamic length are checked at runtime.

For an indexed search, order by the distance operator in ascending order
and specify a limit. Match the operator class to the distance. The column's
index declaration is for `effect-db` migrations. `Query.createTable` creates
only the table.

| Order by | Operator | Operator class | Index methods |
| --- | --- | --- | --- |
| `l2Distance` | `<->` | `operatorClass.l2` | HNSW, IVFFlat |
| `cosineDistance` | `<=>` | `operatorClass.cosine` | HNSW, IVFFlat |
| `negativeInnerProduct` | `<#>` | `operatorClass.innerProduct` | HNSW, IVFFlat |
| `l1Distance` | `<+>` | `operatorClass.l1` | HNSW |

Use `innerProduct` to get the dot product with its original sign. All five
operations propagate SQL nulls. The cosine distance to a zero vector is
`NaN`. Very large coordinates can yield infinite scores. A direct selection
returns JavaScript numbers. Inside JSON, PostgreSQL represents non-finite
scores as `"NaN"`, `"Infinity"` or `"-Infinity"`. L1 ordering requires
pgvector 0.7 or later. See the [pgvector index guide](https://github.com/pgvector/pgvector#indexing)
for index dimension limits and tuning.
