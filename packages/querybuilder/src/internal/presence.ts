import type * as Ast from "./expression-ast.js"
import type * as Scalar from "./scalar.js"
import type { standardDatatypes } from "../standard/datatypes/index.js"

/** Only a bound column guaranteed non-null before the join proves row presence. */
export type Witness = Scalar.Scalar<unknown, Scalar.DbType.Any, "never", string, "scalar", string> & {
  readonly [Ast.TypeId]: Ast.ColumnNode
}

export const PresenceId: unique symbol = Symbol.for("effect-qb/Selection/Presence")

/** A real SQL predicate. It participates in source, grouping, alias and dialect checks. */
export interface Presence<W extends Witness = Witness> extends Scalar.Scalar<
  boolean, ReturnType<typeof standardDatatypes.boolean>, "never",
  W[typeof Scalar.TypeId]["dialect"], "scalar", Scalar.DependenciesOf<W>
> {
  readonly [Ast.TypeId]: Ast.UnaryNode<"isNotNull", W>
  readonly [PresenceId]: true
}

export type PresenceGroup<W extends Witness = Witness> = {
  readonly $present: Presence<W>
}

export const hasPresence = (value: unknown): value is PresenceGroup => {
  const test = (value as Partial<PresenceGroup>).$present
  return test !== undefined && PresenceId in test
}
