import type { SqlFeature } from "./requirements.js"
import * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import * as Table from "../table.js"
import * as Ast from "./ast.js"
import type { Plan, SourceLike } from "./plan.js"

type QueryAst = Ast.Ast<Record<string, unknown>, string, Ast.QueryStatement>
type Source = Extract<SourceLike, { readonly kind: string }>
export type Cte = Extract<Source, { readonly kind: "cte" }> & {
  readonly [Ast.RecursiveId]?: symbol
  readonly [Ast.RecursiveRestrictions]?: ReadonlySet<string>
}
export const isRecursiveReference = (entry: Cte): entry is Cte & { readonly [Ast.RecursiveId]: symbol } =>
  !entry.recursive && entry[Ast.RecursiveId] !== undefined
type SourceClause = Ast.FromClause | Ast.JoinClause
type SourceRole = "target" | "source"

/** All paths to a source in this scope. Mutation targets also expose their first entry as target. */
const eachSource = (ast: QueryAst, visit: (clause: SourceClause, role: SourceRole) => void): void => {
  if (ast.into) visit(ast.into, "target")
  if (ast.targets?.length) {
    for (const target of ast.targets) visit(target, "target")
  } else if (ast.target) visit(ast.target, "target")
  if (ast.from) visit(ast.from, "source")
  for (const from of ast.fromSources ?? []) visit(from, "source")
  if (ast.using) visit(ast.using, "source")
  for (const join of ast.joins) visit(join, "source")
}

export const structuredSource = (source: unknown): Source | undefined =>
  typeof source === "object" && source !== null && "kind" in source && typeof source.kind === "string"
    ? source as Source
    : undefined

/** CTEs owned directly by a statement, excluding nested query scopes. */
export const directCtes = (ast: QueryAst): readonly Cte[] => {
  let definitions = ast.effectCtes?.length ? new Set<Cte>(ast.effectCtes) : undefined
  eachSource(ast, ({ source }) => {
    const definition = structuredSource(source)
    if (definition?.kind === "cte") (definitions ??= new Set()).add(definition)
  })
  return definitions ? [...definitions] : []
}

/**
 * A CTE's own FROM dependencies share its WITH list. Register the entire list
 * before visiting nested expressions so they can refer to any sibling. An
 * already registered plan terminates the walk, including recursive references.
 */
export const registerCtes = <Scope>(
  entries: readonly Cte[],
  local: Scope,
  root: Scope,
  register: (entry: Cte, owner: Scope, writes: boolean) => boolean
): void => {
  for (const entry of entries) {
    if (isRecursiveReference(entry)) continue
    const ast = entry.plan[Ast.TypeId]
    const writes = ast.kind !== "select" && ast.kind !== "set"
    const owner = writes ? root : local
    if (register(entry, owner, writes)) registerCtes(directCtes(ast), owner, root, register)
  }
}

export interface QueryScope {
  readonly plan: Plan.Any
  readonly id: number
  readonly ast: QueryAst
  readonly parent: QueryScope | undefined
  readonly aliases: ReadonlySet<string>
}

export interface QueryVisitor {
  readonly statement?: (scope: QueryScope, plan: Plan.Any) => void
  readonly source?: (scope: QueryScope, clause: SourceClause, role: SourceRole, structured: Source | undefined) => void
  readonly cte?: (scope: QueryScope, cte: Cte) => void
  readonly ddl?: {
    readonly requirements: Set<SqlFeature>
    readonly typeExtensions: ((db: Expression.DbType.Any) => void) | undefined
  }
  /** Return false to stop at a node whose operands belong to another scope. */
  readonly expression?: (scope: QueryScope, value: Expression.Any, node: ExpressionAst.Any, windowCall?: boolean) => void | false
  readonly parameter?: (scope: QueryScope, name?: string) => void
  readonly opaque?: (scope: QueryScope) => void
}

export const expressionNode = (value: Expression.Any): ExpressionAst.Any =>
  (value as Expression.Any & { readonly [ExpressionAst.TypeId]: ExpressionAst.Any })[ExpressionAst.TypeId]

const isExpression = (value: unknown): value is Expression.Any =>
  typeof value === "object" && value !== null && Expression.TypeId in value

/** Traverse expressions by their grammar. Literal payloads, codecs and driver metadata are opaque. */
export const expressionChildren = (
  node: ExpressionAst.Any,
  expression: (value: Expression.Any | undefined, windowCall?: boolean) => void,
  subquery: (query: ExpressionAst.Subquery) => void
): void => {
  if (node.kind === "column" || node.kind === "literal" || node.kind === "parameter") return
  if ("left" in node) expression(node.left)
  if ("right" in node) expression(node.right)
  if ("plan" in node) subquery(node)
  if ("base" in node) expression(node.base)
  // The same expression may also be used in PARTITION BY or ORDER BY.
  if ("value" in node) expression(node.value, node.kind === "window" && node.function === "over")
  if ("values" in node && node.values) {
    for (const value of node.values) if (isExpression(value)) expression(value)
  }
  if ("query" in node && isExpression(node.query)) expression(node.query)
  if ("newValue" in node) expression(node.newValue)
  if ("insert" in node) expression(node.insert)
  if ("entries" in node && node.entries) {
    for (const entry of node.entries) expression(entry.value)
  }
  switch (node.kind) {
    case "function":
      // The first argument is a SQL field keyword, never a parameter.
      if (node.name === "extract") expression(node.args[1])
      else for (const arg of node.args) expression(arg)
      break
    case "case":
      for (const branch of node.branches) {
        expression(branch.when)
        expression(branch.then)
      }
      expression(node.else)
      break
    case "window":
      expression(node.offset)
      expression(node.defaultValue)
      for (const key of node.partitionBy) expression(key)
      for (const term of node.orderBy) expression(term.value)
  }
  if ("modifiers" in node && node.modifiers) {
    if (node.modifiers.orderBy) for (const term of node.modifiers.orderBy) expression(term.value)
    expression(node.modifiers.filter)
  }
}

/** Walk standalone expressions and query clauses with the same subquery boundaries. */
export const expressionWalker = (
  visit: (value: Expression.Any, node: ExpressionAst.Any, windowCall?: boolean) => void | false,
  subquery: (query: ExpressionAst.Subquery) => void
) => {
  const walk = (value: Expression.Any | undefined, windowCall?: boolean): void => {
    if (value === undefined) return
    const node = expressionNode(value)
    if (!node || visit(value, node, windowCall) === false) return
    expressionChildren(node, walk, subquery)
  }
  return (value: Expression.Any | undefined) => walk(value)
}

/** Visit every occurrence, sharing CTE definitions only within their lexical scope. */
export const visitQuery = (root: Plan.Any, visitor: QueryVisitor, recursiveOwner?: symbol): void => {
  const active = new Set<Plan.Any>()
  const recursive = new Set<symbol>()
  if (recursiveOwner) recursive.add(recursiveOwner)
  const rootCtes = new Map<string, Plan.Any>()
  let rootScope: QueryScope
  let nextScope = 0

  const walk = (
    plan: Plan.Any,
    parent: QueryScope | undefined,
    visibleCtes: Map<string, Plan.Any>
  ): void => {
    if (active.has(plan)) return
    active.add(plan)
    const ast: QueryAst = plan[Ast.TypeId]
    const aliases = new Set<string>()
    const scope = { id: nextScope++, plan, ast, parent, aliases }
    if (plan === root) rootScope = scope
    const definitions: { cte: Cte, owner: QueryScope }[] = []
    const entries: Cte[] = [...ast.effectCtes ?? []]
    eachSource(ast, ({ source }) => {
      const entry = structuredSource(source)
      if (entry?.kind !== "cte") return
      if (isRecursiveReference(entry) && !recursive.has(entry[Ast.RecursiveId])) {
        throw new Error(`Recursive reference used outside its definition: ${entry.name}`)
      }
      entries.push(entry)
    })
    registerCtes(entries, scope, rootScope, (cte, owner) => {
      const bindings = owner === rootScope ? rootCtes : visibleCtes
      if ((bindings.get(cte.name) ?? rootCtes.get(cte.name)) === cte.plan) return false
      bindings.set(cte.name, cte.plan)
      definitions.push({ cte, owner })
      return true
    })
    const nested = (child: Plan.Any) => walk(child, scope, new Map(visibleCtes))
    const expression = expressionWalker((value, node, windowCall) => {
      if (visitor.expression?.(scope, value, node, windowCall) === false) return false
      // SQL NULL is inlined. A non-null JSON value can itself be JSON null.
      if (node.kind === "literal" && !ast.ddl &&
        (node.value !== null || value[Expression.TypeId].nullability === "never")) visitor.parameter?.(scope)
      if (node.kind === "parameter") visitor.parameter?.(scope, node.value.name)
    }, (query) => nested(query.plan))
    const selection = (fields: Record<string, unknown>): void => {
      for (const field of Object.values(fields)) {
        if (isExpression(field)) expression(field)
        else if (field && typeof field === "object") selection(field as Record<string, unknown>)
      }
    }
    const assignments = (values: readonly Ast.AssignmentClause[] | undefined): void => {
      for (const assignment of values ?? []) expression(assignment.value)
    }

    visitor.statement?.(scope, plan)
    for (const { cte, owner } of definitions) {
      visitor.cte?.(owner, cte)
      // CTE bodies see peer definitions, but not the containing SELECT's row aliases.
      const token = cte[Ast.RecursiveId]
      if (token) recursive.add(token)
      walk(cte.plan, owner.parent, owner === rootScope ? rootCtes : visibleCtes)
      if (token) recursive.delete(token)
    }
    eachSource(ast, (clause, role) => {
      const source = structuredSource(clause.source)
      visitor.source?.(scope, clause, role, source)
      switch (source?.kind) {
        case "derived":
          walk(source.plan, parent, new Map(visibleCtes))
          break
        case "lateral":
          nested(source.plan)
          break
        case "values":
          source.rows.forEach(selection)
          break
        case "unnest":
          for (const entries of Object.values(source.arrays)) entries.forEach(expression)
          break
        case "tableFunction":
          source.args.forEach(expression)
      }
      // A lateral body can correlate to preceding sources. Its own alias
      // first becomes visible in ON. Later joins cannot satisfy that ON.
      if (aliases.has(clause.tableName)) throw new Error(`Duplicate source '${clause.tableName}' in the same SQL scope`)
      aliases.add(clause.tableName)
      if ("on" in clause) expression(clause.on)
    })

    if (ast.kind === "createTable" && ast.target &&
      (ast.target.source as Table.AnyTable)[Table.TypeId]?.kind === "schema") {
      const table = ast.target.source as Table.AnyTable
      const ddlExpression = (value: unknown) => {
        if (isExpression(value)) expression(value)
        else if (value !== undefined) visitor.opaque?.(scope)
      }
      for (const field of Object.values(table[Table.TypeId].fields)) {
        if (visitor.ddl) {
          visitor.ddl.typeExtensions?.(field.metadata.dbType)
          table[Table.TypeId].checks.columnRequirements(field, visitor.ddl.requirements)
        }
        ddlExpression(field.metadata.generatedValue ?? field.metadata.defaultValue)
      }
      // Only inspect already-resolved constraints. Never call user-provided predicate builders.
      const options = table[Table.OptionsSymbol]
      for (const option of Array.isArray(options) ? options : [options]) {
        if (visitor.ddl) table[Table.TypeId].checks.optionRequirements(option, visitor.ddl.requirements)
        if (option?.kind === "check") ddlExpression(option.predicate)
      }
    }
    // A set's projection mirrors its first operand and is not evaluated a second time.
    if (ast.setBase) nested(ast.setBase as Plan.Any)
    else selection(ast.select)
    for (const operation of ast.setOperations ?? []) nested(operation.query as Plan.Any)
    ast.distinctOn?.forEach(expression)
    // The destination is visible to RETURNING and ON CONFLICT, but not to
    // VALUES expressions, INSERT SELECT or their correlated subqueries.
    if (ast.into) aliases.delete(ast.into.tableName)
    assignments(ast.values)
    assignments(ast.set)
    switch (ast.insertSource?.kind) {
      case "values":
        for (const row of ast.insertSource.rows) assignments(row.values)
        break
      case "unnest":
        for (const column of ast.insertSource.values) {
          for (const item of column.values) {
            if (isExpression(item)) expression(item)
            else visitor.parameter?.(scope)
          }
        }
        break
      case "query":
        nested(ast.insertSource.query as Plan.Any)
    }
    if (ast.into) aliases.add(ast.into.tableName)
    if (ast.conflict) {
      if (ast.conflict.target?.kind === "columns") expression(ast.conflict.target.where)
      assignments(ast.conflict.values)
      expression(ast.conflict.where)
    }
    if (ast.merge) {
      expression(ast.merge.on)
      expression(ast.merge.whenMatched?.predicate)
      if (ast.merge.whenMatched?.kind === "update") assignments(ast.merge.whenMatched.values)
      // The unmatched branch inserts a new row. There is no target row to read.
      if (ast.target) aliases.delete(ast.target.tableName)
      expression(ast.merge.whenNotMatched?.predicate)
      assignments(ast.merge.whenNotMatched?.values)
      if (ast.target) aliases.add(ast.target.tableName)
    }
    for (const clause of ast.where) expression(clause.predicate)
    ast.groupBy.forEach(expression)
    for (const clause of ast.having) expression(clause.predicate)
    for (const clause of ast.orderBy) expression(clause.value)
    expression(ast.limit)
    expression(ast.offset)
    active.delete(plan)
  }
  walk(root, undefined, rootCtes)
}
