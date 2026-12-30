import { pipe } from "effect/Function"
import { Casing, Column, ForeignKey, Index, PrimaryKey, type PrimaryKeyModifier, Query, Table, Unique } from "effect-qb"
import * as Pg from "effect-qb/postgres"

const entries = Table.make("entries", {
  id: Column.int(),
  tenant: Column.text(),
  label: Column.text().pipe(Column.nullable)
})

const compound = entries.pipe(Index.make(t => t.label), PrimaryKey.make(t => [t.tenant, t.id]))
const entryKey = PrimaryKey.make((t: typeof entries) => t.id).pipe(PrimaryKey.named("entry_pk"))
const renamed = entries.pipe(entryKey)
const renamedViaPipe = pipe(entries, entryKey)
const standalone = pipe(entries, PrimaryKey.make(t => t.id))
const direct = PrimaryKey.make(entries, t => t.id)
const patch: Table.UpdateOf<typeof compound> = { label: null }
const row: Table.InsertOf<typeof standalone> = { tenant: "alpha", id: 1, label: null }
// @ts-expect-error a composite primary key remains excluded from updates after an index
const keyPatch: Table.UpdateOf<typeof compound> = { tenant: "beta" }
// @ts-expect-error standalone pipe retains primary-key metadata
const standalonePatch: Table.UpdateOf<typeof standalone> = { id: 2 }
// @ts-expect-error naming a key retains its columns
const namedPatch: Table.UpdateOf<typeof renamed> = { id: 2 }
// @ts-expect-error the detached named key also works through Effect's standalone pipe
const detachedPatch: Table.UpdateOf<typeof renamedViaPipe> = { id: 2 }
// @ts-expect-error a non-nullable primary key cannot accept null
const badInsert: Table.InsertOf<typeof direct> = { id: null, tenant: "alpha" }

const named = entries.pipe(PrimaryKey.make(t => t.id, PrimaryKey.named("entries_pk")), Index.make(t => t.label))
const namedPatchOk: Table.UpdateOf<typeof named> = { tenant: "beta", label: null }
// @ts-expect-error a named key is still read-only when another column is nullable
const namedId: Table.UpdateOf<typeof named> = { id: 2 }
Query.upsert(named, row, "id")
// @ts-expect-error naming the key does not make unrelated columns unique
Query.upsert(named, row, "tenant")

const name = PrimaryKey.named("tenant_entry_pk")
const deferred = entries.pipe(
  Index.make(t => t.label),
  PrimaryKey.make(t => [t.tenant, t.id], name, Pg.PrimaryKey.initiallyDeferred)
)
const deferredPatch: Table.UpdateOf<typeof deferred> = { label: null }
// @ts-expect-error both members of a named composite key are read-only
const deferredTenant: Table.UpdateOf<typeof deferred> = { tenant: "beta" }
// @ts-expect-error the second member stays read-only after deferral
const deferredId: Table.UpdateOf<typeof deferred> = { id: 2 }
// @ts-expect-error a deferred key cannot arbitrate conflicts by constraint name
Query.insert(deferred, row).pipe(Pg.Query.onConflict({ constraint: "tenant_entry_pk" }))
// @ts-expect-error a named selector must reject nullable fields
entries.pipe(PrimaryKey.make(t => t.label, name))
// @ts-expect-error deferring a composite key cannot hide a nullable member
entries.pipe(Index.make(t => t.tenant), PrimaryKey.make(t => [t.id, t.label], name, Pg.PrimaryKey.deferrable))
// @ts-expect-error a nullable member is invalid in the first position too
pipe(entries, PrimaryKey.make(t => [t.label, t.id], Pg.PrimaryKey.initiallyDeferred, name))
// @ts-expect-error only primary-key modifiers are accepted
entries.pipe(PrimaryKey.make(t => t.id, Unique.named("not_pk")))
// @ts-expect-error the named form also validates empty constraint names
entries.pipe(PrimaryKey.make(t => t.id, PrimaryKey.named("")))
// @ts-expect-error a widened modifier could hide deferral
entries.pipe(PrimaryKey.make(t => t.id, name, Pg.PrimaryKey.deferrable as PrimaryKeyModifier))
const extra = [Pg.PrimaryKey.deferrable]
// @ts-expect-error a variable-length list could hide deferral
entries.pipe(PrimaryKey.make(t => t.id, name, ...extra))

// @ts-expect-error nullable columns cannot become inline primary keys
Column.int().pipe(Column.nullable, Column.primaryKey)
// @ts-expect-error inline primary keys cannot become nullable
Column.int().pipe(Column.primaryKey, Column.nullable)
// @ts-expect-error inferred selectors must return non-nullable fields
entries.pipe(Table.primaryKey(t => t.label))
// @ts-expect-error data-first primary keys reject nullable fields
PrimaryKey.make(entries, entries.label)
// @ts-expect-error the callback form validates the whole tuple
PrimaryKey.make(entries, t => [t.tenant, t.label])
// @ts-expect-error a nullable composite member cannot be hidden among other options
entries.pipe(Index.make(t => t.tenant), PrimaryKey.make(t => [t.id, t.label]))
// @ts-expect-error the first option is checked too
entries.pipe(PrimaryKey.make(t => t.label), Index.make(t => t.tenant))
// @ts-expect-error casing preserves nullability
entries.pipe(Casing.withCasing("snake_case"), PrimaryKey.make(t => t.label))
// @ts-expect-error the generic Effect pipe cannot bypass the selector check
pipe(entries, PrimaryKey.make(t => t.label))
// @ts-expect-error raw options validate inferred column names
entries.pipe(Table.option({ kind: "primaryKey", columns: ["id", "label"] }))
// @ts-expect-error deferring a primary key does not change the non-null rule
entries.pipe(PrimaryKey.make((t: typeof entries) => t.label).pipe(Pg.PrimaryKey.deferrable))

const unbound = PrimaryKey.make(t => t.label)
// @ts-expect-error an untyped, stored selector cannot prove that the key excludes label
entries.pipe(unbound)

const app = Pg.Schema.make("app")
const fields = { id: Column.int(), label: Column.text().pipe(Column.nullable) }
const scoped = app.table("scoped", fields, PrimaryKey.make(t => t.id))
const scopedNamed = app.table("named", fields, Index.make(t => t.label), PrimaryKey.make(t => t.id, name))
// @ts-expect-error schema-scoped named keys retain the exact key
const scopedNamedPatch: Table.UpdateOf<typeof scopedNamed> = { id: 2 }
// @ts-expect-error schema options reject nullable named keys
app.table("named", fields, PrimaryKey.make(t => t.label, name))
// @ts-expect-error a schema option preserves the primary key in the update type
const scopedPatch: Table.UpdateOf<typeof scoped> = { id: 2 }
// @ts-expect-error schema options enforce the same nullability check
app.table("scoped", fields, PrimaryKey.make(t => t.label))
const indexedKey = app.table("indexed_key", fields, Index.make(t => t.label), PrimaryKey.make(t => t.id))
// @ts-expect-error an earlier index cannot erase the primary key
const indexedPatch: Table.UpdateOf<typeof indexedKey> = { id: 2 }
// @ts-expect-error later options cannot bypass the check
app.table("scoped", fields, Index.make(t => t.id), PrimaryKey.make(t => t.label))

declare const conditional: boolean
const modifiers = conditional ? [name] as const : [name, Pg.PrimaryKey.deferrable] as const
const maybeDeferred = entries.pipe(PrimaryKey.make(t => t.id, ...modifiers))
// @ts-expect-error the key is not guaranteed to be an immediate constraint
Query.upsert(maybeDeferred, row, "id")
// @ts-expect-error one of the possible selected columns is nullable
entries.pipe(PrimaryKey.make(t => conditional ? t.id : t.label, name))
const maybeNull = conditional ? Column.int() : Column.int().pipe(Column.nullable)
const maybeKey = conditional ? Column.int() : Column.int().pipe(Column.primaryKey)
// @ts-expect-error one column variant is nullable
maybeNull.pipe(Column.primaryKey)
// @ts-expect-error one column variant is a primary key
maybeKey.pipe(Column.nullable)
// @ts-expect-error selectors check conditional column variants too
Table.make("conditional_entries", { id: maybeNull }).pipe(PrimaryKey.make(t => t.id))

const others = Table.make("others", { id: Column.int(), tenant: Column.text() })
// @ts-expect-error naming a detached key cannot rebind its selector to a different table
others.pipe(entryKey)
const required = pipe(others, PrimaryKey.make(t => t.id, PrimaryKey.named("others_pk")))
const requiredPatch: Table.UpdateOf<typeof required> = { tenant: "beta" }
// @ts-expect-error naming a key must not silently lose its columns on an all-required table
const requiredId: Table.UpdateOf<typeof required> = { id: 2 }
// @ts-expect-error the selector sees the actual table even if all fields are required
others.pipe(PrimaryKey.make(t => t.missing, name))
// @ts-expect-error a nested untyped selector would leave id writable even on a required-only table
others.pipe(PrimaryKey.make(t => t.id).pipe(PrimaryKey.named("others_pk")))
// @ts-expect-error a named composite key cannot capture another table's columns
entries.pipe(PrimaryKey.make(t => [t.tenant, others.id], name))
const captured = PrimaryKey.make(() => entries.id)
entries.pipe(captured)
entries.pipe(Index.make(t => t.label), captured)
entries.pipe(ForeignKey.make(t => t.id, () => others.id))
// @ts-expect-error captured key columns cannot be silently rebound to a different table
others.pipe(captured)
// @ts-expect-error composite keys cannot mix tables
entries.pipe(PrimaryKey.make(() => [entries.tenant, others.id] as const))
// @ts-expect-error captured index columns must belong to the local table
entries.pipe(Index.make(() => others.id))
// @ts-expect-error captured unique columns must belong to the local table
entries.pipe(Unique.make(() => others.id))
// @ts-expect-error only the foreign key reference may select a different table
entries.pipe(ForeignKey.make(() => others.id, () => others.id))
