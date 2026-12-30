import { type IdentifierInput, validateIdentifier } from "./schema-identifier.js"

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

export interface ViewDefinition<Model extends ViewModel = ViewModel> {
  readonly [ViewTypeId]: Model
}

export const isViewDefinition = (value: unknown): value is ViewDefinition =>
  typeof value === "object" && value !== null && ViewTypeId in value

export const toViewModel = <V extends ViewDefinition>(view: V): V[typeof ViewTypeId] => view[ViewTypeId]

/** Represents a trusted SQL view definition without asserting its result types. */
export const fromSql = <const Model extends Omit<ViewModel, "kind">>(
  model: Model & {
    readonly name: IdentifierInput<Model["name"]>
    readonly schemaName?: IdentifierInput<Extract<Model["schemaName"], string>> | undefined
  }
): ViewDefinition<Model & { readonly kind: "view" }> => {
  validateIdentifier(model.name)
  if (model.schemaName !== undefined) validateIdentifier(model.schemaName)
  if (!model.sql.trim() || model.sql.includes("\0")) throw new Error("Expected a non-empty view definition without NUL")
  return { [ViewTypeId]: { ...model, kind: "view" } }
}
