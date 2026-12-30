import type { RenderState, SqlDialect } from "./dialect.js"
import { isParameter, sameParameter } from "./parameter.js"
import * as Query from "./query/plan.js"
import { toDriverValue, type DriverValueContext } from "./runtime/driver-value-mapping.js"

// A fragment may be reordered or spliced more than once. Keep references to
// value slots until the entire statement (including its WITH clause) is ready.
// NUL is reserved by the compiler and cannot occur in SQL text or identifiers.
export const slot = (state: RenderState, value: unknown): string => {
  const n = state.params.push(value)
  return state.placeholder === "$" ? "$" + n : state.placeholder ?? `\0${n}\0`
}

export const boundLiteral = (dialect: string) =>
  (value: unknown, state: RenderState, context: DriverValueContext = {}): string => {
    if (isParameter(value)) return slot(state, value)
    const encoded = toDriverValue(value, context.dialect === dialect && context.valueMappings === state.valueMappings
      ? context : { dialect, valueMappings: state.valueMappings, ...context })
    if (encoded === null) return "null"
    if (dialect !== "sqlite" && typeof encoded === "boolean") return encoded ? "true" : "false"
    return slot(state, encoded)
  }

// Grouping keys describe expressions, but two driver mappings can encode
// the same value differently. Share a fragment only when its SQL and actual
// bindings agree. Marker names alone do not establish identity.
export const equivalentFragments = (left: string, right: string, slots: readonly unknown[]): boolean => {
  const a = left.split("\0")
  const b = right.split("\0")
  return a.length === b.length && a.every((part, i) => {
    if (i % 2 === 0) return part === b[i]
    const x = slots[Number(part) - 1]
    const y = slots[Number(b[i]) - 1]
    return Object.is(x, y) ||
      (isParameter(x) && isParameter(y) && sameParameter(x, y) && x.jsonValue === y.jsonValue)
  })
}

const finalize = (fragment: string, slots: readonly unknown[], dialect: string) => {
  let start = fragment.indexOf("\0")
  if (start < 0) return { sql: fragment, params: [] }
  // Most statements use each slot once, in order. Keep the original bindings
  // and build an index only for reordered, omitted or repeated fragments.
  let offset = 0
  let sql = ""
  for (let n = 1; n <= slots.length; n++) {
    const reference = `\0${n}\0`
    if (!fragment.startsWith(reference, start)) break
    sql += fragment.slice(offset, start) + (dialect === "postgres" ? "$" + n : "?")
    offset = start + reference.length
    start = fragment.indexOf("\0", offset)
    if (start < 0) {
      if (n === slots.length) return { sql: sql + fragment.slice(offset), params: slots }
      break
    }
  }
  const params: unknown[] = []
  const positions = dialect === "postgres" ? [] as number[] : undefined
  const parts = fragment.split("\0")
  if (parts.length % 2 === 0) throw new Error("Invalid SQL parameter reference")
  for (let i = 1; i < parts.length; i += 2) {
    const index = Number(parts[i])
    if (!Number.isSafeInteger(index) || index <= 0 || index > slots.length || String(index) !== parts[i]) {
      throw new Error("Invalid SQL parameter reference")
    }
    // Numbered placeholders can share one binding. Anonymous placeholders
    // consume one value for each occurrence, even within a repeated fragment.
    const position = positions?.[index] ?? params.push(slots[index - 1])
    if (positions) positions[index] = position
    parts[i] = positions ? `$${position}` : "?"
  }
  return { sql: parts.join(""), params }
}

export const renderPlan = (
  plan: Query.Plan.Any,
  dialect: SqlDialect,
  options: Pick<RenderState, "valueMappings" | "casing" | "projection">
) => {
  const state: RenderState = {
    params: [],
    valueMappings: options.valueMappings,
    casing: options.casing,
    projection: options.projection ?? "client",
    ctes: [],
    cteSources: new Map(),
    unqualifiedTables: new Set(),
    sourceNames: new Map()
  }
  const rendered = dialect.renderQueryAst(Query.getAst(plan), state, dialect)
  return {
    ...finalize(rendered.sql, state.params, dialect.name),
    projections: rendered.projections,
    valueMappings: state.valueMappings
  }
}
