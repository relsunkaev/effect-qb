import type * as Expression from "../scalar.js"
import * as Table from "../table-state.js"
import { normalizeColumnList } from "../table-options.js"
import type { ConflictTargetClause } from "./ast.js"
import { referenceOf } from "./conflict-reference.js"
import type * as Query from "./plan.js"

type ConflictColumns = string | readonly string[]
type ConflictInput = ConflictColumns | { readonly columns: ConflictColumns; readonly where?: Query.PredicateInput } |
  { readonly constraint: string }

// Check logical names when building the plan and physical names once the
// renderer's casing is known. Other constraints can be managed externally.
export const conflictConstraintName = (table: Table.AnyTable, name: string, physical = (key: string) => key) => {
  const result = physical(name)
  if (table[Table.TypeId].conflictArbiters.some(key =>
    key.scope === "deferrable" && key.name !== undefined && physical(key.name) === result)) {
    throw new TypeError("A deferrable constraint cannot be a conflict target")
  }
  return result
}

export const conflictClause = (
  table: Table.AnyTable, input: ConflictInput, asExpression: (value: Query.PredicateInput) => Expression.Any
): ConflictTargetClause => {
  const target = typeof input === "string" || !("columns" in input || "constraint" in input)
    ? { columns: input }
    : input
  const keys = table[Table.TypeId].conflictArbiters
  const reference = referenceOf(target)
  if (reference && reference.table !== table) throw new TypeError("Conflict reference belongs to a different table")
  if ("constraint" in target) {
    if (reference && (reference.columns || reference.name !== target.constraint)) {
      throw new TypeError("Changed conflict constraint reference")
    }
    if ("columns" in target || "where" in target) {
      throw new TypeError("A named conflict constraint cannot specify columns or a predicate")
    }
    return { kind: "constraint", name: conflictConstraintName(table, target.constraint) }
  }
  if (reference && !reference.external &&
    (!("index" in target) || reference.name !== target.index ||
      reference.columns !== target.columns || reference.predicate !== target.where)) {
    throw new TypeError("Changed conflict index reference")
  }
  const columns = normalizeColumnList(target.columns)
  const names = new Set(columns)
  const matches = keys.filter(key => key.columns.length === names.size && key.columns.every(column => names.has(column)))
  // PostgreSQL infers all matching indexes, even when just one is deferrable.
  if (names.size !== columns.length || matches.some(key => key.scope === "deferrable") ||
    (reference?.external
      ? target.where === undefined || columns.some(column => !Object.hasOwn(table[Table.TypeId].fields, column))
      : !matches.some(key => key.scope === "unconditional" || target.where !== undefined))) {
    throw new TypeError("Conflict target must match a primary key, non-deferrable unique constraint or unique index")
  }
  return target.where === undefined
    ? { kind: "columns", columns }
    : { kind: "columns", columns, where: asExpression(target.where), ...(reference && { indexPredicate: true }) }
}
