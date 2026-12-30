import { Check, Column, Index, PrimaryKey, Query, Table, Type } from "effect-qb"
import * as Pg from "effect-qb/postgres"

export const label = Query.column("label", Type.text())
const lower = Pg.Function.lower(label)

export const labels = Pg.Schema.make("catalog").table("labels", {
  label: Column.varchar(40),
  folded: Column.text().pipe(Column.generated(lower))
}).pipe(
  Check.make("label_present", Query.isNotNull(lower)).pipe(Pg.Check.noInherit),
  Index.make(t => t.label).pipe(
    Pg.Index.keys(() => [{ expression: lower }]),
    Pg.Index.where(Query.eq(lower, "active"))
  )
)

export const translations = Table.make("translations", {
  label: Column.text(),
  locale: Column.text(),
  value: Column.text()
}).pipe(
  Index.make(t => t.value),
  PrimaryKey.make(t => [t.label, t.locale])
)

export const revisionKey = PrimaryKey.named("translation_revision_pk")
export const revisions = Table.make("revisions", {
  locale: Column.text(),
  revision: Column.int(),
  note: Column.text().pipe(Column.nullable)
}).pipe(
  Index.make(t => t.note),
  PrimaryKey.make(t => [t.locale, t.revision], revisionKey, Pg.PrimaryKey.initiallyDeferred)
)
