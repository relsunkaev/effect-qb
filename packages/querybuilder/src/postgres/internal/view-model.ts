import { validateIdentifier } from "./schema-identifier.js"

/** A view in the normalized catalog. SQL contains only its defining query. */
export interface ViewModel {
  readonly kind: "view"
  readonly extensions?: readonly string[]
  readonly name: string
  readonly schemaName?: string | undefined
  readonly sql: string
  readonly materialized: boolean
  readonly dependencies: readonly { readonly schemaName?: string | undefined; readonly name: string }[]
}

export const ViewTypeId: unique symbol = Symbol.for("effect-qb/postgres/View")

export interface ViewDefinition {
  readonly [ViewTypeId]: ViewModel
}

export const isViewDefinition = (value: unknown): value is ViewDefinition =>
  typeof value === "object" && value !== null && ViewTypeId in value

export const toViewModel = (view: ViewDefinition): ViewModel => view[ViewTypeId]

/** Represents a trusted SQL view definition without asserting its result types. */
export const fromSql = (model: Omit<ViewModel, "kind">): ViewDefinition => {
  validateIdentifier(model.name)
  if (model.schemaName !== undefined) validateIdentifier(model.schemaName)
  if (!model.sql.trim() || model.sql.includes("\0")) throw new Error("Expected a non-empty view definition without NUL")
  return { [ViewTypeId]: { ...model, kind: "view" } }
}
