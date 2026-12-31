import * as Table from "../table-state.js"
import type { TableLike } from "./plan.js"

export const targetSourceDetails = (table: TableLike) => {
  const { name, baseName } = table[Table.TypeId]
  return { sourceName: name, sourceBaseName: baseName }
}

export const sourceDetails = (source: TableLike | { readonly name: string; readonly baseName: string }) => {
  if (Table.TypeId in source) return targetSourceDetails(source)
  return { sourceName: source.name, sourceBaseName: source.baseName }
}
