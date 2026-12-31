import type { SchemaModel } from "effect-qb/postgres/metadata"

export interface ObjectId {
  readonly kind: "schema" | "extension" | "enum" | "domain" | "sequence" | "table" | "view" | "external"
  /** An extension has a database-wide name. Its schema is empty until introspection resolves it. */
  readonly schema: string
  readonly name: string
  readonly externalKind?: "relation" | "type" | "sequence"
}

export interface Dependency {
  readonly object: ObjectId
  readonly requires: ObjectId
  readonly kind: "schema" | "extension" | "foreignKey" | "type" | "sequence" | "relation"
}

/** Installed extensions are externally managed. Never generate CREATE, ALTER or DROP EXTENSION. */
export interface Extension {
  readonly kind: "extension"
  readonly name: string
  readonly schemaName: string
  readonly version: string
  /** Base types owned by this extension in its installation schema. */
  readonly types?: readonly string[]
}

export type CatalogModel = SchemaModel & {
  readonly schemas?: readonly string[]
  /** Visible user functions that can change how PostgreSQL resolves a text argument. */
  readonly textFunctionOverloads?: readonly string[]
  /** Non-default operator classes used by indexes and visible without qualification. */
  readonly visibleOperatorClasses?: readonly { readonly method: string; readonly schemaName: string; readonly name: string }[]
  /** Absent on declarations and older snapshots where installed extensions are unknown. */
  readonly extensions?: readonly Extension[]
}

export const schemasOf = (model: CatalogModel): readonly string[] =>
  [...new Set([
    ...(model.schemas ?? []),
    ...[...model.tables, ...model.enums, ...model.domains ?? [], ...model.views ?? [], ...model.sequences ?? []]
      .map((item) => item.schemaName ?? "public")
  ])].sort()

export type CatalogId = ObjectId | {
  readonly kind: "index" | "constraint"
  readonly schema: string
  readonly name: string
  readonly table: string
} | {
  readonly kind: "constraint"
  readonly schema: string
  readonly name: string
  readonly domain: string
}

/** Identity is structural. Quoted names containing periods must never be joined into a dotted key. */
export const identity = (object: CatalogId): string =>
  JSON.stringify([object.kind, object.kind === "extension" ? null : object.schema, object.name,
    "table" in object ? ["table", object.table] : "domain" in object ? ["domain", object.domain] : object.externalKind])

export type EdgeKind = Dependency["kind"] | "owner"
