import { analyze, type QueryAnalysis } from "./internal/query/analysis.js"
import type { IsUnion } from "./internal/query/dsl-source-types.js"
import type { UnorderedPage } from "./internal/query/page-lint.js"
import type { CompletePlan, Plan, PlanRequirements, StatementOfPlan, UnfilteredMutation } from "./internal/query/plan.js"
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

// Brand the built-ins by identity. A custom rule using the same diagnostic
// code can apply entirely different logic and must remain a runtime check.
const builtInId: unique symbol = Symbol("effect-qb/Lint")
export type BuiltIn<Code extends string> = Rule<Code> & { readonly [builtInId]: Code }

const builtIn = <Code extends string>(code: Code, apply: Rule<Code>): BuiltIn<Code> =>
  Object.assign(apply, { [builtInId]: code })

/** Report the same full-table writes that Executor.requireMutationFilter would reject. */
export const noUnboundedMutation = builtIn("unbounded-mutation", ({ unboundedMutations }) =>
  unboundedMutations.filter(mutation => !mutation.allowAllRows).map(({ statement, tables }) => ({
    code: "unbounded-mutation",
    severity: "warning",
    message: `${statement.toUpperCase()} may affect every row of ${tables.join(", ")}. Check the filter or confirm full-table intent with Query.allowAllRows.`
  })))

export const unorderedPagination = builtIn("unordered-pagination", ({ unorderedPages }) =>
  unorderedPages.map(scope => ({
    code: "unordered-pagination", severity: "warning", scope,
    message: "LIMIT or OFFSET without ORDER BY. Specify an order if row choice matters."
  })))

export const noOpaqueSql = builtIn("opaque-sql", ({ opaque }) =>
  opaque ? [{
    code: "opaque-sql", severity: "warning",
    message: "Review SQL whose effects cannot be determined by inspection."
  }] : [])

export const requireInsertColumns = builtIn("missing-insert-columns", ({ incompleteInsert }) =>
  incompleteInsert ? [{
    code: "missing-insert-columns", severity: "error", scope: incompleteInsert.scope,
    message: `Missing required columns ${incompleteInsert.columns.join(", ")} for ${incompleteInsert.table}.`
  }] : [])

/** Logical occurrences only. Rendering can inline or expand parameters. */
export const maxParameters = (maximum: number): Rule<"parameter-budget"> => {
  if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("Expected a nonnegative integer parameter budget")
  return ({ parameters }) => parameters > maximum ? [{
    code: "parameter-budget", severity: "warning",
    message: `Found ${parameters} logical parameter occurrences, exceeding the budget of ${maximum}.`
  }] : []
}

export const defaults = Object.freeze([requireInsertColumns, noUnboundedMutation, unorderedPagination, noOpaqueSql] as const)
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

type Selected<Rules extends readonly Rule[], Index extends keyof Rules = Extract<keyof Rules, `${number}`>> = {
  [K in Index]: true extends IsUnion<Rules[K]> ? never : Rules[K] extends BuiltIn<infer Code> ? Code : never
}[Index]

type Findings<P extends Plan.Any, Code, Requirements = PlanRequirements<P>> =
  | ("unordered-pagination" extends Code
      ? [UnorderedPage<P> | Extract<Requirements, { readonly unorderedPage: true }>] extends [never]
        ? never : "unordered-pagination"
      : never)
  | ("opaque-sql" extends Code ? "opaque" extends Requirements ? "opaque-sql" : never : never)
  | ("unbounded-mutation" extends Code
      ? [UnfilteredMutation<P> | Extract<Requirements, { readonly unfilteredMutation: true }>] extends [never]
        ? never : "unbounded-mutation"
      : never)
  | ("missing-insert-columns" extends Code
      ? StatementOfPlan<P> extends "insert"
        ? CompletePlan<P> extends { readonly __effect_qb_missing_required_columns__: unknown }
          ? "missing-insert-columns" : never
        : never
      : never)

type Violations<P extends Plan.Any, Code> = P extends unknown
  ? 0 extends (1 & PlanRequirements<P>) ? never : Findings<P, Code>
  : never

export interface Enforcement<Rules extends readonly Rule[]> {
  <P extends Plan.Any>(plan: P & NoInfer<[Violations<P, Selected<Rules>>] extends [never] ? unknown : {
    readonly __effect_qb_lint__: Violations<P, Selected<Rules>>
  }>): P
}

export class LintError extends Error {
  readonly _tag = "LintError"
  constructor(readonly diagnostics: readonly Diagnostic[]) {
    super(diagnostics.map(diagnostic => diagnostic.message).join("\n"))
  }
}

/**
 * Enforce all selected findings, including warnings, on a completed plan.
 * Typed built-ins reject proven violations. Custom rules, dynamic lists and
 * parameter counts are decided by the same traversal as check().
 */
export function enforce(): Enforcement<typeof defaults>
export function enforce<const Rules extends readonly Rule[]>(rules: Rules): Enforcement<Rules>
export function enforce(rules: readonly Rule[] = defaults): unknown {
  return (plan: Plan.Any) => {
    const diagnostics = check(plan, rules)
    if (diagnostics.length) throw new LintError(diagnostics)
    return plan
  }
}
