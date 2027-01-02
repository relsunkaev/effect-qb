import type { Policies } from "../../standard/checked.js"
import { connects } from "./connected.js"
import { orderedTable } from "./order-proof.js"
import type { Plan } from "./plan.js"
import { rowBounds } from "./row-count.js"
import { expressionNode, visitQuery, type QueryScope } from "./visitor.js"

type Ast = QueryScope["ast"]

export const deterministic = (ast: Ast, dialect?: string): boolean => {
  const page = ast.limit ?? ast.offset
  if (!page || (ast.kind === "select" && !ast.from && !ast.fromSources?.length && !ast.joins.length)) return true
  const size = expressionNode(page)
  if (size.kind === "literal" && size.value === 0) return true
  return !!orderedTable(ast, { dialect: dialect === "mysql" || dialect === "sqlite" ? dialect : "postgres" })
}

const connected = (ast: Ast): boolean => {
  const left = Object.create(null)
  for (const source of [ast.from, ast.target, ast.using, ...ast.targets ?? [], ...ast.fromSources ?? []]) {
    if (source) left[source.tableName] = true
  }
  for (const join of ast.joins) {
    if (join.kind !== "cross" && (!join.on || !connects(join.on, left, join.tableName))) return false
    left[join.tableName] = true
  }
  return true
}

// Inspect the final tree, including nested and prebuilt plans that may have
// entered the application without going through its configured builders.
export const inspect = (policy: Policies, plan: Plan.Any, dialect: string): keyof Policies | undefined => {
  let issue: keyof Policies | undefined
  let exists: Plan.Any | undefined
  visitQuery(plan, {
    statement({ ast }, current) {
      const existenceOnly = current === exists
      exists = undefined
      if (issue) return
      if (policy.connectedJoins && ast.joins.length && !connected(ast)) issue = "connectedJoins"
      else if (policy.deterministicPagination && !existenceOnly && !deterministic(ast, dialect)) issue = "deterministicPagination"
    },
    expression(_scope, _value, node) {
      if (node.kind === "exists") exists = node.plan
      if (!issue && policy.strictScalar && node.kind === "scalarSubquery" && rowBounds(node.plan)[1] > 1) {
        issue = "strictScalar"
      }
    }
  })
  return issue
}
