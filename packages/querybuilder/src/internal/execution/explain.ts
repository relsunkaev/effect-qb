import * as Renderer from "../renderer.js"
import type { ExplainOptions } from "../executor.js"
import type { FlatRow } from "../row-decoder.js"

/** Builds a dialect-specific EXPLAIN statement around an already rendered query. */
export const explainQuery = <Dialect extends string>(
  query: Renderer.RenderedQuery<unknown, Dialect>,
  options: ExplainOptions = {}
): Renderer.RenderedQuery<FlatRow, Dialect> => {
  const analyze = options.analyze ?? false
  const format = options.format ?? "text"
  if (typeof analyze !== "boolean" || (format !== "text" && format !== "json")) {
    throw new Error("EXPLAIN requires a boolean analyze option and text or json format")
  }
  let prefix: string
  switch (query.dialect) {
    case "postgres":
      prefix = `explain (${[
        ...(analyze ? ["analyze true"] : []),
        `format ${format}`
      ].join(", ")}) `
      break
    case "mysql":
      if (analyze && format === "json") {
        throw new Error("MySQL EXPLAIN ANALYZE cannot be combined with JSON format")
      }
      prefix = analyze ? "explain analyze " : format === "json" ? "explain format=json " : "explain "
      break
    case "sqlite":
      if (analyze || format === "json") {
        throw new Error("SQLite EXPLAIN QUERY PLAN does not support analyze or JSON format")
      }
      prefix = "explain query plan "
      break
    default:
      if (analyze || format === "json") {
        throw new Error("Portable EXPLAIN only supports text plans without analyze")
      }
      prefix = "explain "
  }
  return {
    ...query,
    sql: prefix + query.sql,
    projections: [],
    [Renderer.TypeId]: {
      row: undefined as unknown as FlatRow,
      dialect: query.dialect
    }
  }
}
