import * as ExpressionAst from "./expression-ast.js"
import * as Plan from "./row-set.js"
import * as Expression from "./scalar.js"
import type { AnyTable } from "./table.js"
import type { TableOptionSpec } from "./table-options.js"

// Plans read a table's metadata without loading the table builder or its schema derivation.
export type {
  AnyTable, ConflictArbiter, DdlExpressionLike, DeclaredNames, DeclaredTableOptions,
  InsertOf, KnownIndexNames, UpdateOf
} from "./table.js"

/** Symbol used to attach table-definition metadata. */
export const TypeId: unique symbol = Symbol.for("effect-qb/Table")
/** Symbol for the normalized table option list. */
export const OptionsSymbol: unique symbol = Symbol.for("effect-qb/Table/normalizedOptions")
/** Symbol used by `Table.Class` to declare table-level options. */
export const options: unique symbol = Symbol.for("effect-qb/Table/declaredOptions")

const checkDialectsOf = (options: TableOptionSpec | readonly TableOptionSpec[]): readonly string[] =>
  (Array.isArray(options) ? options : [options]).flatMap((option) => {
    if (option?.kind !== "check") return []
    const dialect = typeof option.predicate === "object" && option.predicate !== null && Expression.TypeId in option.predicate
      ? option.predicate[Expression.TypeId].dialect
      : "standard"
    return [option.noInherit ? "postgres" : "standard", dialect]
  }).filter((dialect) => dialect !== "standard")

export const createTableDialect = (table: AnyTable): string => {
  const dialects = new Set([table[Plan.TypeId].dialect, ...checkDialectsOf(table[OptionsSymbol])])
  dialects.delete("standard")
  if (dialects.size > 1) {
    throw new Error(`Conflicting SQL dialects in CREATE TABLE: ${[...dialects].join(", ")}`)
  }
  return dialects.values().next().value ?? "standard"
}

export const assertWritable = (source: unknown): void => {
  if (typeof source === "object" && source !== null && TypeId in source &&
    (source[TypeId] as { readonly kind?: string }).kind === "view") {
    throw new Error("Cannot mutate a read-only view")
  }
}

// Views expose table-shaped read metadata, but never own write checks.
export const writableChecks = (table: AnyTable): AnyTable[typeof TypeId]["checks"] => {
  assertWritable(table)
  return table[TypeId].checks
}

export const containsCheckSubquery = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null) return false
  if (ExpressionAst.TypeId in value) {
    const ast = value[ExpressionAst.TypeId] as ExpressionAst.Any
    if ("plan" in ast) return true
    if (ast.kind === "literal") return false
    return containsCheckSubquery(ast)
  }
  return Object.values(value).some(containsCheckSubquery)
}
