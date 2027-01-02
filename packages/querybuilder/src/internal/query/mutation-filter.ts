import * as Table from "../table.js"
import type { PredicateFormula } from "../predicate/formula.js"
import { columnPredicateKey, hidePredicateKeys } from "../predicate/runtime.js"
import type * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import * as Ast from "./ast.js"
import { expressionNode, type QueryScope } from "./visitor.js"

// Table metadata is stable across plans. The assignments and predicate are not.
const columnKeys = new WeakMap<Table.AnyTable, { keys: Map<string, string>; generated: string[] }>()
const updateKeys = (table: Table.AnyTable) => {
  let cached = columnKeys.get(table)
  if (!cached) {
    const { fields, name } = table[Table.TypeId]
    const keys = new Map<string, string>()
    const generated: string[] = []
    for (const column of Object.keys(fields)) {
      const key = columnPredicateKey(name, column)
      keys.set(column, key)
      if (fields[column]!.metadata.generated) generated.push(key)
    }
    columnKeys.set(table, cached = { keys, generated })
  }
  return cached
}

// WHERE and ON describe old values. Hide changed and generated columns,
// including their JSON paths, before inferring the shape of RETURNING.
export const updatePredicate = (ast: Ast.Ast<unknown, string, Ast.QueryStatement>, formula: PredicateFormula) => {
  const changed: string[] = []
  for (const { tableName, source } of ast.targets ?? []) {
    const { keys, generated } = updateKeys(source as Table.AnyTable)
    for (const assignment of ast.set ?? []) {
      if (!assignment.tableName || assignment.tableName === tableName) changed.push(keys.get(assignment.columnName)!)
    }
    if (generated.length) changed.push(...generated)
  }
  return hidePredicateKeys(formula, key => changed.includes(key) ||
    (key.includes("#json:") && changed.some(root => key.startsWith(root + "#json:"))))
}

// Compare only stable leaves. Evaluating the same volatile function twice can give different results.
const sameOperand = (a: Expression.Any, b: Expression.Any): boolean => {
  const left = expressionNode(a)
  const right = expressionNode(b)
  if (left?.kind === "column" && right?.kind === "column") {
    return left.tableName === right.tableName && left.columnName === right.columnName
  }
  return (left?.kind === "literal" || left?.kind === "parameter") && left.kind === right?.kind &&
    left.value === right.value
}

const requiredOperand = (value: Expression.Any, ast: QueryScope["ast"]): boolean => {
  const node = expressionNode(value)
  if (node?.kind === "literal") return node.value !== null
  if (value[Expression.TypeId].nullability !== "never") return false
  return node?.kind === "parameter" || (node?.kind === "column" &&
    (node.tableName === ast.target?.tableName || !!ast.targets?.some((t) => t.tableName === node.tableName)) &&
    ast.joins.every(({ kind }) => kind !== "right" && kind !== "full"))
}

const opposite: Partial<Record<ExpressionAst.BinaryKind, ExpressionAst.BinaryKind>> = {
  eq: "neq", neq: "eq", gt: "lte", lt: "gte", lte: "gt", gte: "lt",
  isDistinctFrom: "isNotDistinctFrom", isNotDistinctFrom: "isDistinctFrom"
}

const isComparison = (node: ExpressionAst.Any): node is ExpressionAst.BinaryNode =>
  Object.hasOwn(opposite, node.kind)

const reverse: Partial<Record<ExpressionAst.BinaryKind, ExpressionAst.BinaryKind>> = {
  gt: "lt", lt: "gt", gte: "lte", lte: "gte"
}

// Index stable terms once per disjunction, including nested ORs and negated ANDs.
// Literal and bind identities stay local. No input value is serialized.
const complements = (ast: QueryScope["ast"]) => {
  const identities = new Map<unknown, number>()
  const seen = new Set<string>()
  const identity = (value: unknown) => {
    if (!identities.has(value)) identities.set(value, identities.size)
    return identities.get(value)
  }
  const key = (value: Expression.Any) => {
    const node = expressionNode(value)
    if (node.kind === "column") return JSON.stringify([node.tableName, node.columnName])
    if (node.kind === "parameter") return `p${identity(node.value)}`
    if (node.kind !== "literal") return
    // The same input can bind differently when aligned to different column codecs.
    const { dbType, driverValueMapping, runtimeSchema } = value[Expression.TypeId]
    return `l${identity(node.value)}:${identity(dbType)}:${identity(driverValueMapping)}:${identity(runtimeSchema)}`
  }
  const match = (test: string, inverse: string, negated: boolean) => {
    seen.add(negated ? inverse : test)
    return seen.has(negated ? test : inverse)
  }
  return (predicate: Expression.Any, negated: boolean) => {
    const node = expressionNode(predicate)
    if (node.kind === "column" && requiredOperand(predicate, ast)) {
      return match(`true:${key(predicate)}`, `false:${key(predicate)}`, negated)
    }
    if (node.kind === "isNull" || node.kind === "isNotNull") {
      const operand = key(node.value)
      return operand !== undefined && match(`null:${operand}`, `present:${operand}`, negated !== (node.kind === "isNotNull"))
    }
    // A comparison and its opposite both produce NULL for a missing operand.
    if (!isComparison(node) || (node.kind !== "isDistinctFrom" && node.kind !== "isNotDistinctFrom" &&
        (!requiredOperand(node.left, ast) || !requiredOperand(node.right, ast)))) return false
    const left = key(node.left)
    const right = key(node.right)
    if (left === undefined || right === undefined) return false
    // Reversing two columns can change which collation SQL uses.
    const swapped = expressionNode(node.left).kind !== "column" && expressionNode(node.right).kind === "column"
    const pair = swapped ? `${right}:${left}` : `${left}:${right}`
    const kind = swapped ? reverse[node.kind] ?? node.kind : node.kind
    return match(`${kind}:${pair}`, `${opposite[kind]}:${pair}`, negated)
  }
}

// Keep SQL NULL distinct from an unknown result. Neither NULL nor NOT NULL matches a row.
const constantPredicate = (predicate: Expression.Any, ast: QueryScope["ast"]): boolean | null | undefined => {
  const node = expressionNode(predicate)
  if (predicate[Expression.TypeId].nullability === "always") return null
  switch (node?.kind) {
    case "literal": return typeof node.value === "boolean" ? node.value : undefined
    // Untyped callers can pass no candidates. SQLite accepts this even for NULL.
    case "in":
    case "notIn": {
      const [value, ...candidates] = node.values
      if (!candidates.length) return node.kind === "notIn"
      if (value && requiredOperand(value, ast) && candidates.some(item => sameOperand(value, item))) {
        return node.kind === "in"
      }
      return undefined
    }
    case "between": {
      const [value, low, high] = node.values
      return value && low && high && requiredOperand(value, ast) && sameOperand(value, low) &&
        sameOperand(value, high) ? true : undefined
    }
    case "exists":
    case "inSubquery": {
      // A SELECT of the outer column without a source or filter always
      // produces one row. A correlated predicate can still eliminate it.
      const sub = node.plan[Ast.TypeId]
      if (sub.kind !== "select" || sub.from || sub.joins.length || sub.where.length || sub.having.length ||
          sub.limit || sub.offset || sub.groupBy.length || sub.fromSources?.length) return undefined
      if (node.kind === "exists") return true
      const [value] = Object.values(sub.select) as Expression.Any[]
      return value && requiredOperand(node.left, ast) && sameOperand(value, node.left) ? true : undefined
    }
    case "isNull":
    case "isNotNull": {
      if (node.value[Expression.TypeId].nullability === "always") return node.kind === "isNull"
      return requiredOperand(node.value, ast) ? node.kind === "isNotNull" : undefined
    }
    case "lt":
    case "lte":
    case "gt":
    case "gte":
    case "eq":
    case "neq":
    case "isDistinctFrom":
    case "isNotDistinctFrom": {
      const nullSafe = node.kind === "isDistinctFrom" || node.kind === "isNotDistinctFrom"
      const leftNull = node.left[Expression.TypeId].nullability === "always"
      const rightNull = node.right[Expression.TypeId].nullability === "always"
      if (leftNull || rightNull) {
        if (!nullSafe) return null
        if (leftNull && rightNull) return node.kind === "isNotDistinctFrom"
        return requiredOperand(leftNull ? node.right : node.left, ast) ? node.kind === "isDistinctFrom" : undefined
      }
      if (sameOperand(node.left, node.right) && (nullSafe || requiredOperand(node.left, ast))) {
        return node.kind === "eq" || node.kind === "isNotDistinctFrom" || node.kind === "lte" || node.kind === "gte"
      }
      const left = expressionNode(node.left)
      const right = expressionNode(node.right)
      if (left?.kind !== "literal" || right?.kind !== "literal") return undefined
      const a = left.value
      const b = right.value
      // Avoid assuming SQL collation or numeric coercion beyond exact integers.
      if (typeof a === "boolean" && typeof b === "boolean") {
        if (node.kind === "eq" || node.kind === "isNotDistinctFrom") return false
        return node.kind === "neq" || node.kind === "isDistinctFrom" ? true : undefined
      }
      if (typeof a !== "number" || typeof b !== "number" || !Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return undefined
      if (node.kind === "lt" || node.kind === "lte") return a < b
      if (node.kind === "gt" || node.kind === "gte") return a > b
      return node.kind === "neq" || node.kind === "isDistinctFrom"
    }
    default: return undefined
  }
}

type Filter =
  | boolean
  | { kind: "test"; predicate: Expression.Any; negated: boolean }
  | { kind: "and" | "or"; terms: Filter[] }

// Push NOT down before simplifying. At a WHERE leaf both NULL and NOT NULL
// exclude a row. Drop neutral terms before looking for complementary predicates,
// so nesting empty dynamic conditions cannot hide either half of an OR.
const simplifyFilter = (predicate: Expression.Any, ast: QueryScope["ast"], negated = false): Filter => {
  const node = expressionNode(predicate)
  if (node.kind === "not") return simplifyFilter(node.value, ast, !negated)
  if (node.kind === "and" || node.kind === "or") {
    const and = (node.kind === "and") !== negated
    const terms: Filter[] = []
    for (const value of node.values) {
      const term = simplifyFilter(value, ast, negated)
      if (term === !and) return term
      if (term !== and) terms.push(term)
    }
    if (!terms.length) return and
    if (terms.length === 1) return terms[0]!
    return { kind: and ? "and" : "or", terms }
  }
  const value = constantPredicate(predicate, ast)
  if (value === null) return false
  if (value !== undefined) return value !== negated
  return { kind: "test", predicate, negated }
}

// A bind-only or source-only condition can match every row of a mutation target.
const mayMatchEveryRow = (
  filter: Filter, ast: QueryScope["ast"], target: string, matches?: ReturnType<typeof complements>
): boolean => {
  if (typeof filter === "boolean") return filter
  if (filter.kind === "test") {
    return !Object.hasOwn(filter.predicate[Expression.TypeId].dependencies, target) ||
      !!matches?.(filter.predicate, filter.negated)
  }
  if (filter.kind === "and") return filter.terms.every(term => mayMatchEveryRow(term, ast, target))
  const disjunction = matches ?? complements(ast)
  return filter.terms.some(term => mayMatchEveryRow(term, ast, target, disjunction))
}

// WHERE and JOIN can follow a mutation. Check the final statement when
// inspected, and only bring this code into builders for whole-table writes.
export const unboundedTargets = (ast: QueryScope["ast"]) => {
  const targets = ast.targets ?? (ast.target ? [ast.target] : [])
  if (targets.length === 1 && ast.kind !== "truncate") {
    const target = targets[0]!.tableName
    for (const { predicate } of ast.where) {
      const node = expressionNode(predicate)
      // A target column compared to a literal cannot be a self-comparison.
      if (node.kind === "eq" && expressionNode(node.left).kind === "column" &&
          expressionNode(node.right).kind === "literal" && Object.hasOwn(predicate[Expression.TypeId].dependencies, target)) return []
      if (!mayMatchEveryRow(simplifyFilter(predicate, ast), ast, target)) return []
    }
    return targets
  }
  const filters = ast.where.map(({ predicate }) => simplifyFilter(predicate, ast))
  return targets.filter(target => ast.kind === "truncate" ||
    filters.every(filter => mayMatchEveryRow(filter, ast, target.tableName)))
}
