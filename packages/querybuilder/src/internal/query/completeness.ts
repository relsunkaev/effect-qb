import * as Table from "../table.js"
import type { QueryAnalysis } from "./analysis.js"
import type { QueryScope } from "./visitor.js"

/** Match Table.InsertOf without requiring values while an INSERT is still being built. */
export const incompleteInsert = ({ id, ast }: Pick<QueryScope, "id" | "ast">): QueryAnalysis["incompleteInsert"] => {
  if (ast.kind !== "insert" && !ast.merge?.whenNotMatched) return
  const target = ast.into ?? ast.target
  if (!target) return
  const fields = (target.source as Table.AnyTable)[Table.TypeId].fields
  const values = ast.values ?? ast.merge?.whenNotMatched?.values
  const names = Object.keys(fields)
  if (!ast.insertSource && values?.length === names.length && values.every((v, i) => v.columnName === names[i])) return
  const supplied = new Set(ast.insertSource?.columns ?? values?.map(({ columnName }) => columnName))
  const columns = names.filter((name) => {
    const { generated, nullable, hasDefault } = fields[name]!.metadata
    return !generated && !nullable && !hasDefault && !supplied.has(name)
  })
  if (columns.length === 0) return
  return Object.freeze({ scope: id, table: target.baseTableName, columns: Object.freeze(columns) })
}

/** Check only the assembled query, so a nested expression can still bind an outer source. */
export const assertComplete = (analysis: Pick<QueryAnalysis, "dependencies" | "incompleteInsert" | "nullableObjectKey">): void => {
  const missing = analysis.incompleteInsert
  if (missing) throw new Error(`Missing required insert columns for '${missing.table}': ${missing.columns.join(", ")}`)
  if (analysis.nullableObjectKey) {
    throw new Error(`${analysis.nullableObjectKey} requires a non-null key after joins. Exclude NULL keys with WHERE or FILTER.`)
  }
  // Query.column is an explicitly unqualified SQL name, including in DDL expressions.
  const unresolved = analysis.dependencies.find(({ source, sourceScope }) => source !== "" && sourceScope === undefined)
  if (unresolved) throw new Error(`Unbound source '${unresolved.source}' for column '${unresolved.column}'`)
}
