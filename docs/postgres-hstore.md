# PostgreSQL key-value pairs with hstore

Use [hstore](https://www.postgresql.org/docs/16/hstore.html) for a flat set of
named text values. For example, products in different categories can have
different labels. Install the extension once in a migration. This example
assumes the `extensions` schema exists.

```sql
CREATE EXTENSION hstore WITH SCHEMA extensions;
```

```ts
import { Column, Query, Table } from "effect-qb"
import * as Hstore from "effect-qb/postgres/hstore"

const hs = Hstore.make("extensions")
const products = Table.make("products", {
  id: Column.int().pipe(Column.primaryKey),
  labels: hs.column()
})

const insert = Query.insert(products, {
  id: 1, labels: { color: "blue", size: null }
})

const find = Query.select({
  id: products.id,
  size: hs.get(products.labels, "size"),
  hasSize: hs.hasKey(products.labels, "size")
}).pipe(
  Query.from(products),
  Query.where(hs.contains(products.labels, { color: "blue" }))
)

const update = Query.update(products, {
  labels: hs.remove(hs.merge(products.labels, { size: "L" }), "color")
}).pipe(Query.where(Query.eq(products.id, 1)))
```

For the inserted row, `find` returns `size: null` and `hasSize: true`. A missing
key would give `size: null` and `hasSize: false`. If the whole column is SQL
`NULL`, both results are `null`. The update replaces the size, removes the
color and preserves all unrelated keys.

Application values are `Hstore.Entries`, a readonly record of strings and
nulls. Keys and values are bound as data. The string `"NULL"` stays a string.
PostgreSQL casts selected stores to JSONB for the driver while expressions
inside the query still operate on native `hstore` values.

Use `Hstore.make("extensions")` to qualify the type and operators. If PostgreSQL
can find the extension on its `search_path`, use `Hstore.column()`,
`Hstore.get()` and the other helpers directly.
