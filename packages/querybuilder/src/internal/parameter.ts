import type { QueryAnalysis } from "./query/analysis.js"

declare const OwnerId: unique symbol
const ParameterId: unique symbol = Symbol.for("effect-qb/Parameter")
const TemplateId: unique symbol = Symbol("effect-qb/Template")

/** Phantom metadata for inspecting a plan whose input values are still absent. */
export declare const Unbound: unique symbol
export interface UnboundPlan<Parameterized extends boolean = true> {
  readonly [Unbound]: Parameterized
}

/** An identity scoped to one statement. Names are never interpolated in SQL. */
export interface ParameterMarker<Name extends string = string, Owner = unknown> {
  readonly [OwnerId]?: Owner
  readonly [ParameterId]: symbol
  readonly name: Name
  readonly jsonValue?: true
}

export const parameter = <Name extends string>(name: Name): ParameterMarker<Name> =>
  ({ [ParameterId]: Symbol(name), name })

export const isParameter = (value: unknown): value is ParameterMarker =>
  typeof value === "object" && value !== null && ParameterId in value

export const sameParameter = (left: ParameterMarker, right: ParameterMarker): boolean =>
  left[ParameterId] === right[ParameterId]

/** Only the compiler may receive unresolved slots. Keep its analysis local to this render. */
export const template = <P extends object>(plan: P, analysis: QueryAnalysis): P =>
  Object.create(plan, { [TemplateId]: { value: analysis } })

export const templateAnalysis = (plan: object): QueryAnalysis | undefined =>
  (plan as { readonly [TemplateId]?: QueryAnalysis })[TemplateId]

export const assertBound = (plan: object, params: readonly unknown[] | undefined): void => {
  if (TemplateId in plan) return
  const unbound = params?.find(isParameter)
  if (unbound) throw new Error(`Unbound statement parameter '${unbound.name}'`)
}
