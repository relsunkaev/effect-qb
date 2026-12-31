import * as Table from "../table-state.js"
import type { QueryAnalysis } from "./analysis.js"
import type { QueryScope } from "./visitor.js"

/** Match Table.InsertOf without requiring values while an INSERT is still being built. */
export const incompleteInsert = ({ id, ast }: QueryScope): QueryAnalysis["incompleteInsert"] => {
  if (ast.kind !== "insert" && !ast.merge?.whenNotMatched) return
  const target = ast.into ?? ast.target
  if (!target) return
  Table.assertWritable(target.source)
  const fields = (target.source as Table.AnyTable)[Table.TypeId].fields
  const values = ast.values ?? ast.merge?.whenNotMatched?.values
  const supplied = new Set(ast.insertSource?.columns ?? values?.map(({ columnName }) => columnName))
  const columns = Object.keys(fields).filter((name) => {
    const { generated, nullable, hasDefault } = fields[name]!.metadata
    return !generated && !nullable && !hasDefault && !supplied.has(name)
  })
  if (columns.length === 0) return
  return Object.freeze({ scope: id, table: target.baseTableName, columns: Object.freeze(columns) })
}

/** Check only the assembled query, so a nested expression can still bind an outer source. */
export const assertComplete = (analysis: QueryAnalysis): void => {
  const missing = analysis.incompleteInsert
  if (missing) throw new Error(`Missing required insert columns for '${missing.table}': ${missing.columns.join(", ")}`)
  if (analysis.nullableObjectKey) {
    throw new Error(`${analysis.nullableObjectKey} requires a non-null key after joins. Exclude NULL keys with WHERE or FILTER.`)
  }
  // Query.column is an explicitly unqualified SQL name, including in DDL expressions.
  const unresolved = analysis.dependencies.find(({ source, sourceScope }) => source !== "" && sourceScope === undefined)
  if (unresolved) throw new Error(`Unbound source '${unresolved.source}' for column '${unresolved.column}'`)
}
