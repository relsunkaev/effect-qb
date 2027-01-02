import { isAggregateCall } from "../expression-ast.js"
import { resultTypes } from "../runtime/branch-type.js"
import * as Ast from "./ast.js"
import type { Plan } from "./plan.js"
import { directCtes, isRecursiveReference, structuredSource, visitQuery, type QueryScope } from "./visitor.js"

export const nativeAliases = {
  int: "int4", integer: "int4", smallint: "int2", bigint: "int8",
  real: "float4", boolean: "bool", decimal: "numeric", datetime: "timestamp"
} as const

const native = (kind: string) =>
  Object.hasOwn(nativeAliases, kind) ? nativeAliases[kind as keyof typeof nativeAliases] : kind

// A set operand and a derived FROM source can carry a reference on
// PostgreSQL. An expression subquery is never a valid placement.
export const recursiveRestrictions = (
  seed: Plan.Any, step: Plan.Any, combined: Plan.Any, token: symbol
): ReadonlySet<string> => {
  const excluded = new Set<string>()
  const positions = new Map<Plan.Any, boolean>([[step, false]])
  let recursiveScope: QueryScope | undefined
  const excludeServers = () => { excluded.add("postgres"); excluded.add("mysql") }
  const postgresOnly = () => { excluded.add("sqlite"); excluded.add("mysql") }

  visitQuery(step, {
    statement(scope, plan) {
      const { ast } = scope
      if (!positions.has(plan)) return
      const nullable = positions.get(plan)!
      if (ast.kind === "set") {
        // The AST flattens a left-associated chain. INTERSECT ALL and
        // EXCEPT ALL exclude both operands. EXCEPT excludes only its right.
        const arms = ast.setOperations ?? []
        let leftAllowed = true
        for (let index = arms.length - 1; index >= 0; index--) {
          const arm = arms[index]!
          if (arm.kind !== "union" && arm.all) {
            leftAllowed = false
            break
          }
          if (arm.kind !== "except") positions.set(arm.query as Plan.Any, nullable)
        }
        if (leftAllowed) positions.set(ast.setBase as Plan.Any, nullable)
      }
      const check = (input: unknown, optional: boolean) => {
        const source = structuredSource(input)
        if (source?.kind === "derived" || source?.kind === "lateral") {
          positions.set(source.plan, optional)
        }
        if (source?.kind !== "cte" || !isRecursiveReference(source) || source[Ast.RecursiveId] !== token) return
        if (recursiveScope) throw new TypeError("A recursive CTE step can reference itself only once")
        recursiveScope = scope
        if (plan !== step || ast.groupBy.length || ast.orderBy.length || ast.limit || ast.offset) postgresOnly()
        // A local WITH makes SQLite wrap the operand in a subquery.
        if (directCtes(ast).some(entry => !isRecursiveReference(entry))) excluded.add("sqlite")
        if (ast.distinct) excluded.add("mysql")
        if (optional) excludeServers()
      }
      let optional = nullable
      for (let i = ast.joins.length - 1; i >= 0; i--) {
        const join = ast.joins[i]!
        check(join.source, optional || join.kind === "left" || join.kind === "full")
        if (join.kind === "right" || join.kind === "full") optional = true
      }
      if (ast.from) check(ast.from.source, optional)
    },
    source(scope, _, __, source) {
      if (source?.kind === "cte" && isRecursiveReference(source) && source[Ast.RecursiveId] === token && recursiveScope !== scope) {
        throw new TypeError("A recursive reference cannot appear inside an expression subquery or restricted set operand")
      }
    },
    expression(scope, _, node, windowCall) {
      if (scope !== recursiveScope) return
      if (node.kind === "window") postgresOnly()
      if (!windowCall && isAggregateCall(node)) throw new TypeError("A recursive CTE step cannot aggregate its recursive input")
    }
  }, token)
  if (!recursiveScope) return excluded
  const seedTypes = resultTypes(seed[Ast.TypeId])
  const output = resultTypes(combined[Ast.TypeId])
  if (seedTypes.some((value, i) => native(value.dbType.kind) !== native(output[i]!.dbType.kind))) excluded.add("postgres")
  return excluded
}
