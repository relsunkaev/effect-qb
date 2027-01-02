import { Query, Scalar, Table } from "effect-qb"
import * as Pg from "effect-qb/postgres"
import * as Sq from "effect-qb/sqlite"
import { catalogEntries, indexedEntries, label, labels, revisions, translations } from "./dist/table-options.js"

declare const indexed: boolean
const entries = catalogEntries(indexed)
const note: Table.UpdateOf<typeof entries> = { note: null }
const unkeyed: Table.UpdateOf<ReturnType<typeof indexedEntries>> = { id: 2 }
Query.upsert(entries, { id: 1 }, "id")
// @ts-expect-error conditional spreads preserve read-only keys through declaration emit
const changedId: Table.UpdateOf<typeof entries> = { id: 2 }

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

const edit: Table.UpdateOf<typeof revisions> = { note: null }
// @ts-expect-error declaration emit preserves the named composite key
const rekey: Table.UpdateOf<typeof revisions> = { revision: 2 }
const insertRevision = Query.insert(revisions, { locale: "en", revision: 1, note: null })
// @ts-expect-error the constraint retains its exact name and deferrability
insertRevision.pipe(Pg.Query.onConflict({ constraint: "translation_revision_pk" }))
Pg.Renderer.make().render(Query.createTable(revisions))
// @ts-expect-error a deferred primary key still requires PostgreSQL
Sq.Renderer.make().render(Query.createTable(revisions))

Pg.Renderer.make().render(Query.createTable(labels))
// @ts-expect-error the check still requires PostgreSQL
Sq.Renderer.make().render(Query.createTable(labels))
