import type { RenderedAst, RenderState, SqlDialect } from "../dialect.js"
import * as Query from "../query/plan.js"
import { directCtes, isRecursiveReference, registerCtes } from "../query/visitor.js"
import * as Table from "../table.js"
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

const assertWritable = (source: unknown): void => {
  if (typeof source === "object" && source !== null && Table.TypeId in source &&
    (source[Table.TypeId] as { readonly kind?: string }).kind === "view") {
    throw new Error("Cannot mutate a read-only view")
  }
}

const renderBodyWithDependencies = (
  render: RenderBody,
  ast: Ast,
  state: RenderState,
  dialect: SqlDialect
): RenderedAst => {
  assertWritable(ast.into?.source)
  assertWritable(ast.target?.source)
  for (const target of ast.targets ?? []) assertWritable(target.source)
  registerQuerySources(ast, state)

  const entries = directCtes(ast)
  if (!entries.length) return render(ast, state, dialect)

  // A nested SELECT may use a later sibling. Its reference must emit the
  // sibling in the original WITH list before the referring definition.
  const root = state.root ?? state
  registerCtes(entries, state, root, (cte, owner, writes) => {
    const key = nameKey(cte.name, dialect)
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
