import { boundColumnName, hasImmediateKey } from "../key-proof.js"
import * as Table from "../table.js"
import type { SupportedDialect } from "./requirements.js"
import type { QueryScope } from "./visitor.js"

// Joins and derived sources can repeat even a complete key. Ordinary
// nullable UNIQUE keys can tie unless NULLS NOT DISTINCT was declared.
export const orderedTable = (
  ast: QueryScope["ast"], strict?: { readonly dialect?: SupportedDialect; readonly witness?: Table.AnyTable }
): Table.AnyTable | undefined => {
  if (ast.kind !== "select" || !ast.from || !ast.orderBy.length || ast.joins.length ||
    ast.groupBy.length || ast.setOperations?.length || ast.fromSources?.length) return
  const source = ast.from.source as Table.AnyTable
  const state = source[Table.TypeId]
  if (!state || (state.kind !== "schema" && state.kind !== "alias")) return
  return state.checks.proveOrdering(source, ast.orderBy, strict)
}

export const proveOrdering = (
  source: Table.AnyTable, orderBy: QueryScope["ast"]["orderBy"],
  strict?: { readonly dialect?: SupportedDialect; readonly witness?: Table.AnyTable }
): Table.AnyTable | undefined => {
  const state = source[Table.TypeId]
  const { witness, dialect } = strict ?? {}
  const names = new Set<string>()
  for (const term of orderBy) {
    const name = boundColumnName(source, term.value)
    if (name === undefined || (strict && names.has(name))) return
    if (witness && witness !== source && boundColumnName(witness, term.value) !== name) return
    names.add(name)
  }
  if (witness && witness !== source && !hasImmediateKey(witness, names, true)) return
  const keys = dialect === undefined || dialect === "postgres"
    ? names : [...names].filter(name => !state.fields[name]!.metadata.nullable)
  return hasImmediateKey(source, keys, true) ? source : undefined
}
