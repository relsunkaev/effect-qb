import * as Ast from "./internal/expression-ast.js"
import { PresenceId, type Presence, type PresenceGroup, type Witness } from "./internal/presence.js"
import { sourceFields, type SelectionShape } from "./internal/query/plan.js"
import { nullTest } from "./internal/query/unary.js"
import * as Scalar from "./internal/scalar.js"
import { standardDatatypes } from "./standard/datatypes/index.js"

export type { Presence, Witness }

type Fields = Readonly<Record<string, SelectionShape>>
// Keep contextual inference open for nested expressions. Once the keys are
// known, reject groups whose fields could all be omitted.
type GroupFields<F> = { readonly $present?: never } & (
  string extends keyof F ? unknown : Partial<F> extends F ? never : unknown
)

/** SQL fields for an optional nested object. Only the requested fields reach the decoded row. */
type BoundWitness<W extends Witness> = W & (W[typeof Ast.TypeId]["tableName"] extends "" ? never : unknown)

export type OptionalSelection<W extends Witness, F extends Fields> = F & PresenceGroup<W>

/**
 * Decode a missing joined row as null. The witness must be a non-nullable bound
 * column, and need not be selected. The SQL presence bit keeps a present object
 * distinguishable even when all its selected fields are null.
 */
export function optional<W extends Witness>(witness: BoundWitness<W>):
  <const F extends Fields>(fields: F & GroupFields<NoInfer<F>>) => OptionalSelection<W, NoInfer<F>>
export function optional<W extends Witness, const F extends Fields>(
  witness: BoundWitness<W>, fields: F & GroupFields<NoInfer<F>>
): OptionalSelection<W, NoInfer<F>>
export function optional<W extends Witness>(witness: W, fields?: Fields): unknown {
  const state = witness?.[Scalar.TypeId]
  const column = witness?.[Ast.TypeId]
  if (column?.kind !== "column" || !column.tableName || !Object.hasOwn(state.dependencies, column.tableName) || state.nullability !== "never") {
    throw new Error("Selection.optional requires a non-nullable bound column as its witness")
  }
  const group = <const F extends Fields>(fields: F): OptionalSelection<W, F> => {
    const entries = Scalar.TypeId in fields ? [] : sourceFields(fields)
    if (!entries.length || entries.some(([name]) => name === "$present")) {
      throw new Error("Selection.optional requires a non-empty projection object without the reserved key '$present'")
    }
    const predicate = nullTest("isNotNull", witness, standardDatatypes.boolean())
    const $present: Presence<W> = Object.assign(predicate, { [PresenceId]: true as const })
    const selection = Object.fromEntries([["$present", $present], ...entries]) as OptionalSelection<W, F>
    return Object.freeze(selection)
  }
  return fields === undefined ? group : group(fields)
}
