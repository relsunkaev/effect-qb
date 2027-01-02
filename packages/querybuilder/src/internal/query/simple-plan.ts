import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import { isPrimitiveValue, primitiveTag } from "../runtime/value.js"
import * as Table from "../table.js"
import * as RowSet from "../row-set.js"
import { flattenSelection } from "../projections.js"
import {
  allDialects, collectUnboundedMutations, tableName,
  type QueryAnalysis, type SourceDependency, type TableAccess, type UnboundedMutation
} from "./analysis.js"
import { postgresSortable } from "../datatypes/capabilities.js"
import { orderedTable } from "./order-proof.js"
import type { Plan } from "./plan.js"
import { supportedDialects, sqlFeatures } from "./requirements.js"
import * as Ast from "./ast.js"
import { expressionNode, structuredSource } from "./visitor.js"

// Only primitive expressions with no user hooks are stable across renders.
// Keep mutable literals, parameter markers and custom SQL invocation-local.
export const stableExpression = (
  value: Expression.Any,
  node: ExpressionAst.Any,
  check?: (value: Expression.Any) => boolean
): boolean => {
  const { dbType, driverValueMapping, runtimeSchema } = value[Expression.TypeId]
  if (driverValueMapping || dbType.driverValueMapping || "element" in dbType || "base" in dbType) return false
  switch (node.kind) {
    case "column": return !node.casing && !!primitiveTag(runtimeSchema)
    case "literal": return isPrimitiveValue(runtimeSchema, node.value)
    case "not": case "isNull": case "isNotNull":
      return !check || check(node.value)
    case "eq": case "neq": case "lt": case "lte": case "gt": case "gte": case "like":
      return !check || check(node.left) && check(node.right)
    case "and": case "or": case "in": case "notIn": case "between":
      return !check || node.values.every(check)
    default: return false
  }
}

// Scope zero has no outer bindings. Cache only immutable physical identities,
// never a plan, a predicate, parameters or a mutable report.
const dependencies = new WeakMap<ExpressionAst.ColumnNode, SourceDependency>()
const dependencyOf = (node: ExpressionAst.ColumnNode) => {
  let dependency = dependencies.get(node)
  if (!dependency) {
    dependency = Object.freeze({ scope: 0, sourceScope: 0, source: node.tableName, column: node.columnName })
    dependencies.set(node, dependency)
  }
  return dependency
}

interface Access {
  readonly tables: readonly TableAccess[]
  readonly names: readonly string[]
}
const reads = new WeakMap<Table.AnyTable, Access>()
const writes = new WeakMap<Table.AnyTable, Access>()
const accessOf = (table: Table.AnyTable, alias: string, update: boolean): Access => {
  const cache = update ? writes : reads
  let access = cache.get(table)
  if (!access || access.tables[0]!.alias !== alias) {
    const { baseName: name, schemaName = "public" } = table[Table.TypeId]
    const entry: TableAccess = Object.freeze({
      scope: 0, name, schemaName, alias, access: update ? "write" : "read",
      physicalSchemaName: schemaName, physicalName: name
    })
    access = { tables: Object.freeze([entry]), names: Object.freeze([tableName(name, schemaName)]) }
    cache.set(table, access)
  }
  return access
}

interface PlanFacts {
  primary?: Access
  joins?: TableAccess[]
  readonly dependencies: SourceDependency[]
  parameters: number
  concrete?: boolean
}

// A single scope of physical tables and scalar expressions needs no CTE,
// grouping or feature analysis. Anything else goes through full inspection.
export const simpleFields = (plan: Plan.Any, dialect: string, facts?: PlanFacts) => {
  const ast = plan[Ast.TypeId]
  const update = ast.kind === "update"
  const insert = ast.kind === "insert"
  const source = update ? ast.target : insert ? ast.into : ast.from
  if (!source || ast.effectCtes?.length || ast.lock || ast.distinct || ast.distinctOn ||
      ast.fromSources?.length || ast.groupBy.length || ast.having.length || ast.setBase || ast.setOperations) return
  if (update || insert) {
    if (ast.from || ast.joins.length || ast.orderBy.length || ast.limit || ast.offset) return
    if (update && (ast.targets?.length !== 1 || ast.targets[0] !== source)) return
    // Analyze flat literal inserts here. SQL generation remains dialect-specific.
    if (insert && (!facts || ast.insertSource || ast.conflict || ast.where.length || !ast.values?.length)) return
  } else if (ast.kind !== "select") return
  const compatible = (name: string | undefined) => {
    if (!name || name === "standard") return true
    if (facts) facts.concrete = true
    return name === dialect
  }
  if (!compatible(plan[RowSet.TypeId].dialect)) return

  const first = source.tableName
  // A JOIN predicate cannot refer to sources introduced by a later JOIN.
  const sources = ast.joins.length ? new Set<string>() : undefined
  const add = (clause: Ast.FromClause | Ast.JoinClause) => {
    const table = clause.source as Table.AnyTable
    const state = table?.[Table.TypeId]
    if (!state || state.casing || structuredSource(table) || sources?.has(clause.tableName) ||
        !compatible(table[RowSet.TypeId]?.dialect)) return false
    if (facts) {
      const access = accessOf(table, clause.tableName, update || insert)
      if (!facts.primary) facts.primary = access
      else (facts.joins ??= [...facts.primary.tables]).push(access.tables[0]!)
    }
    sources?.add(clause.tableName)
    return true
  }
  const scalar = (value: Expression.Any): boolean => {
    const node = expressionNode(value)
    if (!node || !compatible(value[Expression.TypeId].dialect)) return false
    if (node.kind === "column" && !(sources ? sources.has(node.tableName) : first === node.tableName)) return false
    if (facts) {
      const db = value[Expression.TypeId].dbType
      if ("extension" in db || "fields" in db || "subtype" in db) return false
      if (node.kind === "literal") facts.parameters++
      if (node.kind === "column") facts.dependencies.push(dependencyOf(node))
    }
    return stableExpression(value, node, scalar)
  }

  if (!add(source)) return
  for (const join of ast.joins) {
    if (join.kind !== "left" && join.kind !== "inner" && join.kind !== "cross") return
    if (!add(join) || (join.on && !scalar(join.on))) return
  }
  // Preserve visitor order for the public dependency list.
  const fields = flattenSelection(ast.select)
  if (insert) {
    if (fields.length || Table.writableChecks(source.source as Table.AnyTable).incompleteInsert({ ast, id: 0 })) return
    for (const entry of ast.values!) if (expressionNode(entry.value).kind !== "literal" || !scalar(entry.value)) return
    return fields
  }
  if (update) {
    if (fields.length && !returningDialects.some(engine => engine === dialect)) return
  } else if (!fields.length) return
  for (const { expression } of fields) {
    if (expressionNode(expression)?.kind !== "column" || !scalar(expression)) return
  }
  if (update) {
    const target = source.source as Table.AnyTable
    if (Table.writableChecks(target).invalidAssignment(ast, source, target[Table.TypeId].fields)) return
    for (const entry of ast.set!) if (entry.tableName !== undefined || !scalar(entry.value)) return
  }
  for (const term of ast.where) if (!scalar(term.predicate)) return
  for (const term of ast.orderBy) {
    if ((term.direction !== "asc" && term.direction !== "desc") || !scalar(term.value) || !postgresSortable(term.value[Expression.TypeId].dbType)) return
  }
  if ((ast.limit && !scalar(ast.limit)) || (ast.offset && !scalar(ast.offset))) return
  return fields
}

const empty: readonly never[] = /*#__PURE__*/ Object.freeze([])
const returning = /*#__PURE__*/ Object.freeze(["returning"] as const)
const returningDialects = /*#__PURE__*/ Object.freeze(supportedDialects.filter(engine => sqlFeatures.returning[engine]))
const writeOnly = /*#__PURE__*/ Object.freeze(["write"] as const)
const readOnly = /*#__PURE__*/ Object.freeze(["read"] as const)

// Collect the complete report during validation. Expressions with their
// own capabilities or type extensions require the general query visitor.
export const inspectSimple = (plan: Plan.Any, dialect: string) => {
  const ast = plan[Ast.TypeId]
  if (ast.kind !== "select" && ast.kind !== "update" && ast.kind !== "insert") return
  const facts: PlanFacts = { dependencies: [], parameters: 0 }
  const fields = simpleFields(plan, dialect, facts)
  if (!fields) return
  const write = ast.kind !== "select"
  const unbounded: UnboundedMutation[] | undefined = ast.kind === "update" ? [] : undefined
  if (unbounded) collectUnboundedMutations(ast, unbounded)
  const primary = facts.primary!
  const tables = facts.joins ? Object.freeze(facts.joins) : primary.tables
  const names = facts.joins ? Object.freeze([...new Set(tables.map(t => tableName(t.name, t.schemaName)))]) : primary.names
  const returnsRows = write && fields.length > 0
  const analysis: QueryAnalysis = Object.freeze({
    statement: ast.kind, deterministicOrdering: orderedTable(ast) !== undefined,
    tables, reads: write ? empty : names, writes: write ? names : empty,
    requirements: returnsRows ? returning : empty,
    dialects: facts.concrete ? Object.freeze(supportedDialects.filter(name => name === dialect)) :
      returnsRows ? returningDialects : allDialects,
    capabilities: write ? writeOnly : readOnly, extensions: empty,
    dependencies: Object.freeze(facts.dependencies), ctes: empty, parameters: facts.parameters, opaque: false,
    unboundedMutations: unbounded?.length ? Object.freeze(unbounded) : empty
  })
  return { fields: ast.kind === "insert" ? undefined : fields, analysis }
}
