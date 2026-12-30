import * as Renderer from "../renderer.js"
import type { ExplainOptions } from "../executor.js"
import type { FlatRow } from "../row-decoder.js"

// A query with a union dialect accepts only options shared by all alternatives.
export type ExplainOptionsFor<D extends string> =
  [D] extends ["postgres"] ? ExplainOptions :
  [D] extends ["postgres" | "mysql"] ?
    | { readonly analyze?: boolean; readonly format?: "text" }
    | { readonly analyze?: false; readonly format?: "text" | "json" }
  : { readonly analyze?: false; readonly format?: "text" }

/** Builds a dialect-specific EXPLAIN statement around an already rendered query. */
export const explainQuery = <Dialect extends string>(
  query: Renderer.RenderedQuery<unknown, Dialect>,
  options?: ExplainOptionsFor<NoInfer<Dialect>>
): Renderer.RenderedQuery<FlatRow, Dialect> => explainRuntime(query, options)

// Prepared and erased calls are still validated before invoking the driver.
export const explainRuntime = <Dialect extends string>(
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
