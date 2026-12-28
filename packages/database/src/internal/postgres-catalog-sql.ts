import * as Effect from "effect/Effect"
import { decode, type Catalog } from "./postgres-catalog-snapshot.js"

type FragmentKind = "type" | "expression" | "query"

function* fragments(snapshot: Catalog): Iterable<readonly [FragmentKind, string]> {
  for (const table of snapshot.tables) {
    for (const column of table.columns) {
      yield ["type", column.ddlType]
      if (column.defaultSql) yield ["expression", column.defaultSql]
      if (column.generatedSql) yield ["expression", column.generatedSql]
    }
    for (const option of table.options) {
      if ("predicate" in option && option.predicate) yield ["expression", option.predicate]
      if (option.kind === "index") {
        for (const key of option.keys ?? []) {
          if (key.kind === "expression") yield ["expression", key.expression]
        }
      }
    }
  }
  for (const domain of snapshot.domains) {
    yield ["type", domain.baseType]
    if (domain.defaultSql) yield ["expression", domain.defaultSql]
    for (const check of domain.checks) yield ["expression", check.sql]
  }
  for (const view of snapshot.views) yield ["query", view.sql]
}

// Only inspect syntax. A function call in a valid query may still have side effects.
const checkReadQuery = (node: unknown, kind: FragmentKind): void => {
  if (node === null || typeof node !== "object") return
  for (const [key, child] of Object.entries(node)) {
    if ((kind !== "query" && key === "SubLink") ||
        ["InsertStmt", "UpdateStmt", "DeleteStmt", "MergeStmt", "ParamRef", "lockingClause", "intoClause"].includes(key)) {
      throw new Error("Catalog SQL must be a closed read expression")
    }
    checkReadQuery(child, kind)
  }
}

/** Validate each distinct SQL fragment with the PostgreSQL grammar. No database or source imports. */
export const decodeEffect = (input: string): Effect.Effect<Catalog, unknown> =>
  Effect.tryPromise(async () => {
    const snapshot = decode(input)
    const { parse } = await import("libpg-query")
    const checked = new Set<string>()
    for (const [kind, text] of fragments(snapshot)) {
      const sql = kind === "query" ? text : `select ${kind === "type" ? "null::" + text : "(" + text + ")"} as catalog_value`
      const key = `${kind}:${sql}`
      if (checked.has(key)) continue
      checked.add(key)
      const { stmts } = await parse(sql)
      const stmt = stmts?.[0]?.stmt
      if (stmts?.length !== 1 || !stmt || !("SelectStmt" in stmt) || !stmt.SelectStmt) {
        throw new Error(`Expected one PostgreSQL catalog ${kind}`)
      }
      checkReadQuery(stmt, kind)
      if (kind === "query") continue
      const select = stmt.SelectStmt
      const target = select.targetList?.[0]
      if (select.targetList?.length !== 1 || !target || !("ResTarget" in target) ||
          target.ResTarget?.name !== "catalog_value" ||
          Object.keys(select).some((field) => !["targetList", "limitOption", "op"].includes(field))) {
        throw new Error(`Invalid PostgreSQL catalog ${kind}`)
      }
      if (kind === "type") {
        const value = target.ResTarget.val
        const arg = value && "TypeCast" in value ? value.TypeCast?.arg : undefined
        if (!arg || !("A_Const" in arg) || !arg.A_Const?.isnull) {
          throw new Error("Invalid PostgreSQL type in catalog")
        }
      }
    }
    return snapshot
  })
