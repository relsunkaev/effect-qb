import { Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { label, labels, translations } from "./dist/table-options.js"

const value: Scalar.RuntimeOf<typeof label> = "Active"
// @ts-expect-error The exported column retains its text type.
const invalid: Scalar.RuntimeOf<typeof label> = 42
const insert: Table.InsertOf<typeof labels> = { label: "Active" }
// @ts-expect-error generated columns are read-only
const manual: Table.InsertOf<typeof labels> = { label: "Active", folded: "active" }
const change: Table.UpdateOf<typeof translations> = { value: "Active" }
// @ts-expect-error neither part of the composite primary key is updatable
const updateLabel: Table.UpdateOf<typeof translations> = { label: "Active" }
// @ts-expect-error the second key is also preserved through emit
const updateLocale: Table.UpdateOf<typeof translations> = { locale: "en" }

Pg.Renderer.make().render(Query.createTable(labels))
// @ts-expect-error the check still requires PostgreSQL
Sq.Renderer.make().render(Query.createTable(labels))
