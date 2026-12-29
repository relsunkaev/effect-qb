import { analyze, type QueryAnalysis } from "./internal/query/analysis.js"
import type { Plan } from "./internal/query/plan.js"
import { expressionNode, visitQuery } from "./internal/query/visitor.js"

/** Rules receive inspection facts, never the query AST, bind values or raw SQL. */
export interface Context extends QueryAnalysis {
  /** Statement scopes with a LIMIT or OFFSET and no local ORDER BY. */
  readonly unorderedPages: readonly number[]
}

export interface Diagnostic<Code extends string = string> {
  readonly code: Code
  readonly severity: "error" | "warning"
  readonly message: string
  /** Matches Query.visit numbering when the finding identifies a specific scope. */
  readonly scope?: number
}

export type Rule<Code extends string = string> = (context: Context) => readonly Diagnostic<Code>[]

/** Report the same full-table writes that Executor.requireMutationFilter would reject. */
export const noUnboundedMutation: Rule<"unbounded-mutation"> = ({ unboundedMutations }) =>
  unboundedMutations.filter(mutation => !mutation.allowAllRows).map(({ statement, tables }) => ({
    code: "unbounded-mutation",
    severity: "warning",
    message: `${statement.toUpperCase()} may affect every row of ${tables.join(", ")}. Check the filter or confirm full-table intent with Query.allowAllRows.`
  }))

export const unorderedPagination: Rule<"unordered-pagination"> = ({ unorderedPages }) =>
  unorderedPages.map(scope => ({
    code: "unordered-pagination", severity: "warning", scope,
    message: "LIMIT or OFFSET without ORDER BY. Specify an order if row choice matters."
  }))

export const noOpaqueSql: Rule<"opaque-sql"> = ({ opaque }) =>
  opaque ? [{
    code: "opaque-sql", severity: "warning",
    message: "Review SQL whose effects cannot be determined by inspection."
  }] : []

export const requireInsertColumns: Rule<"missing-insert-columns"> = ({ incompleteInsert }) =>
  incompleteInsert ? [{
    code: "missing-insert-columns", severity: "error", scope: incompleteInsert.scope,
    message: `Missing required columns ${incompleteInsert.columns.join(", ")} for ${incompleteInsert.table}.`
  }] : []

/** Logical occurrences only. Rendering can inline or expand parameters. */
export const maxParameters = (maximum: number): Rule<"parameter-budget"> => {
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("Expected a nonnegative integer parameter budget")
  return ({ parameters }) => parameters > maximum ? [{
    code: "parameter-budget", severity: "warning",
    message: `Found ${parameters} logical parameter occurrences, exceeding the budget of ${maximum}.`
  }] : []
}

export const defaults = Object.freeze([requireInsertColumns, noUnboundedMutation, unorderedPagination, noOpaqueSql])
type DefaultDiagnostic = ReturnType<typeof defaults[number]>[number]

const unorderedPages = (plan: Plan.Any) => {
  const scopes: number[] = []
  let existsOperand: Plan.Any | undefined
  visitQuery(plan, {
    expression(_scope, _value, node) {
      // The visitor enters this operand immediately. The same plan elsewhere can still need ordering.
      if (node.kind === "exists") existsOperand = node.plan
    },
    statement({ id, ast }, current) {
      const testsExistence = current === existsOperand
      existsOperand = undefined
      const page = ast.limit ?? ast.offset
      if (!page || testsExistence || ast.orderBy.length) return
      if (ast.kind === "select" && !ast.from && !ast.fromSources?.length && !ast.joins.length) return
      const clause = expressionNode(page)
      if (clause.kind === "literal" && clause.value === 0) return
      scopes.push(id)
    }
  })
  return Object.freeze(scopes)
}

/** Run the selected rules in order. Supplying a list replaces the defaults. */
export function check(plan: Plan.Any): readonly DefaultDiagnostic[]
export function check<Code extends string>(plan: Plan.Any, rules: readonly Rule<Code>[]): readonly Diagnostic<Code>[]
export function check(plan: Plan.Any, rules: readonly Rule[] = defaults): readonly Diagnostic[] {
  if (!rules.length) return []
  let pages: readonly number[] | undefined
  const context = Object.freeze({
    ...analyze(plan),
    get unorderedPages() { return pages ??= unorderedPages(plan) }
  })
  return rules.flatMap(rule => rule(context))
}
