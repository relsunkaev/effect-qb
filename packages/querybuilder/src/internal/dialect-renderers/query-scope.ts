import type { RenderedAst, RenderState, SqlDialect } from "../dialect.js"
import * as Query from "../query/plan.js"
import { RecursiveRestrictions } from "../query/ast.js"
import { directCtes, isRecursiveReference, registerCtes } from "../query/visitor.js"
import * as Table from "../table-state.js"
import { registerQuerySources } from "./source-context.js"

type RenderBody = SqlDialect["renderQueryAst"]
type Ast = Parameters<RenderBody>[0]

/** Child statements inherit visible names, but own their WITH list and aliases. */
export const renderNestedQuery = (
  plan: Query.Plan.Any,
  state: RenderState,
  dialect: SqlDialect,
  projection: RenderState["projection"] = "server"
): RenderedAst => {
  const child: RenderState = {
    root: state.root ?? state,
    excludedTarget: state.excludedTarget,
    projection,
    params: state.params,
    valueMappings: state.valueMappings,
    casing: state.casing,
    ctes: [],
    cteSources: new Map(state.cteSources),
    unqualifiedTables: new Set(),
    sourceNames: new Map(state.sourceNames)
  }
  const rendered = dialect.renderQueryAst(Query.getAst(plan), child, dialect)
  for (const table of child.unqualifiedTables ?? []) state.unqualifiedTables?.add(table)
  return rendered
}

/** SQLite compound SELECT operands cannot begin with WITH or have a local ORDER BY / LIMIT. */
export const renderSqliteOperand = (
  plan: Query.Plan.Any,
  state: RenderState,
  dialect: SqlDialect
): RenderedAst => {
  const ast = Query.getAst(plan)
  const result = renderNestedQuery(plan, state, dialect, state.projection)
  return ast.kind === "set" || ast.orderBy.length > 0 || ast.limit || ast.offset || directCtes(ast).some((entry) => !isRecursiveReference(entry))
    ? { ...result, sql: `select * from (${result.sql})` }
    : result
}

const nameKey = (name: string, dialect: SqlDialect): string =>
  dialect.name === "sqlite" || dialect.name === "mysql" ? name.toLowerCase() : name

// ON CONFLICT introduces the pseudo-table "excluded". Give a target with
// that SQL name its own binding for the INSERT and its conflict expressions.
export const withConflictAlias = (state: RenderState, name: string, dialect: SqlDialect): RenderState => {
  const binding = state.sourceNames?.get(name)
  if (!binding || nameKey(binding.tableName, dialect) !== "excluded") return state
  return {
    ...state,
    sourceNames: new Map(state.sourceNames).set(name, { ...binding, tableName: "effect_qb_target" })
  }
}

const renderBodyWithDependencies = (
  render: RenderBody,
  ast: Ast,
  state: RenderState,
  dialect: SqlDialect
): RenderedAst => {
  Table.assertWritable(ast.into?.source)
  Table.assertWritable(ast.target?.source)
  for (const target of ast.targets ?? []) Table.assertWritable(target.source)
  const names = state.sourceNames
  if (names?.size) {
    // An inner alias can hide a differently spelled outer table after casing.
    // Keep explicit references to the inner alias valid.
    const local: typeof names = new Map()
    registerQuerySources(ast, { ...state, sourceNames: local })
    if (local.size) {
      const aliases = new Set(Array.from(local.values(), source => nameKey(source.tableName, dialect)))
      // A local alias can hide EXCLUDED, or the target used to qualify
      // MySQL's VALUES(target.column). Keep ordinary local columns visible.
      if (state.excludedTarget) {
        const target = state.excludedTarget[Table.TypeId].name
        const mysql = dialect.name === "mysql"
        const incoming = mysql ? names.get(target)?.tableName ?? target : "excluded"
        if (aliases.has(nameKey(incoming, dialect)) || (mysql && local.has(target))) {
          state = { ...state, excludedTarget: undefined }
        }
      }
      for (const [key, outer] of names) {
        if (aliases.has(nameKey(outer.tableName, dialect))) names.set(key, { ...outer, shadowed: true })
      }
      for (const [key, source] of local) names.set(key, source)
    }
  } else {
    registerQuerySources(ast, state)
  }

  const entries = directCtes(ast)
  if (!entries.length) return render(ast, state, dialect)

  // A nested SELECT may use a later sibling. Its reference must emit the
  // sibling in the original WITH list before the referring definition.
  const root = state.root ?? state
  registerCtes(entries, state, root, (cte, owner, writes) => {
    const key = nameKey(cte.name, dialect)
    if (dialect.name === "postgres" && "effectOnly" in cte && cte.effectOnly === true) {
      throw new TypeError("Reading a modifying CTE requires RETURNING. Use withEffect for an unreferenced write.")
    }
    const existing = owner.cteSources.get(key) ?? root.cteSources.get(key)
    if (existing) {
      if (existing.plan !== cte.plan) {
        throw new Error(`common table expression name is already registered with a different plan: ${cte.name}`)
      }
      return false
    }
    const definition = Query.getAst(cte.plan)
    if (writes && dialect.name !== "postgres") {
      if (Object.keys(definition.select ?? {}).length > 0) {
        throw new Error(`Unsupported ${dialect.name} returning`)
      }
      throw new Error(`Unsupported ${dialect.name} data-modifying cte`)
    }
    if (cte[RecursiveRestrictions]?.has(dialect.name)) {
      throw new TypeError(`Unsupported ${dialect.name} recursive CTE step: ${cte.name}`)
    }
    let emitted = false
    owner.cteSources.set(key, {
      plan: cte.plan,
      emit() {
        if (emitted) return
        emitted = true
        const { sql } = renderBodyWithDependencies(render, definition, {
          ...owner,
          projection: "server",
          sourceNames: new Map(owner.sourceNames)
        }, dialect)
        owner.ctes.push({ name: cte.name, sql, recursive: cte.recursive })
      }
    })
    return true
  })
  for (const cte of entries) {
    if (isRecursiveReference(cte)) continue
    const key = nameKey(cte.name, dialect)
    const binding = state.cteSources.get(key) ?? root.cteSources.get(key)
    if (binding?.plan !== cte.plan) {
      throw new Error(`common table expression name is already registered with a different plan: ${cte.name}`)
    }
    binding.emit()
  }
  return render(ast, state, dialect)
}

/** Only the statement that owns a definition emits it, after its dependencies. */
export const scopedQuery = (render: RenderBody): RenderBody =>
  (ast, state, dialect) => {
    const result = renderBodyWithDependencies(render, ast, state, dialect)
    if (state.ctes.length === 0) return result
    // Check after collecting all definitions. A hoisted writable CTE can
    // shadow an unqualified table rendered earlier in a sibling subquery.
    for (const table of state.unqualifiedTables ?? []) {
      if (state.cteSources.has(nameKey(table, dialect))) {
        throw new Error(`common table expression shadows an unqualified table: ${table}`)
      }
    }
    const recursive = state.ctes.some((entry) => entry.recursive) ? " recursive" : ""
    const definitions = state.ctes.map(({ name, sql }) => `${dialect.quoteIdentifier(name)} as (${sql})`)
    return { ...result, sql: `with${recursive} ${definitions.join(", ")} ${result.sql}` }
  }
