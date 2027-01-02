import type { QueryAnalysis } from "../query/analysis.js"
import type { Plan } from "../query/plan.js"
import type { QueryStatement } from "../query/ast.js"
import { Config, type Configurable, type Guarded } from "./contract.js"

export type ExecutionOperation = "execute" | "executeResult" | "stream" | "explain"

/** Events contain counts and statement kind only, never SQL, row values or bindings. */
export interface ExecutionEvent {
  readonly operation: ExecutionOperation
  readonly dialect: string
  readonly statement: QueryStatement
  readonly stage: "start" | "compiled" | "bound" | "executing" | "decoded" | "success" | "failure" | "interrupted"
  readonly parameterCount?: number
  readonly rowCount?: number
  readonly affectedRows?: number
  readonly cached?: boolean
}

export type ExecutionObserver = (event: ExecutionEvent) => void
export type ExecutionPolicy = (analysis: QueryAnalysis) => boolean

export interface QueryPolicyError {
  readonly _tag: "QueryPolicyError"
  readonly policy: string
  readonly statement: QueryStatement
  /** Set when the policy callback throws. */
  readonly cause?: unknown
}

export interface Settings {
  readonly observers: readonly ExecutionObserver[]
  readonly policies: readonly (
    | { readonly name: string; readonly allow: ExecutionPolicy }
    | { readonly name: string; readonly inspect: (plan: Plan.Any, dialect: string) => string | undefined }
  )[]
  readonly spanName?: string
}

/** Observers run on each event. Returned promises are not awaited. Failures leave query outcomes unchanged. */
export const withObserver = (observer: ExecutionObserver) =>
  <E extends Configurable>(executor: E): E =>
    executor[Config].configure((settings) => ({
      ...settings,
      observers: [...settings.observers, observer]
    })) as E

/** Trace the lifetime of each execution with an Effect span. */
export const withTracing = (name = "effect-qb.query") =>
  <E extends Configurable>(executor: E): E =>
    executor[Config].configure((settings) => ({ ...settings, spanName: name })) as E

export const addPolicy = (allow: ExecutionPolicy, name: string) =>
  (executor: Configurable): Configurable => executor[Config].configure(settings => ({
    ...settings,
    policies: [...settings.policies, { name, allow }]
  }))

// Infer E from the incoming executor. Inferring it again through the policy's
// return type compares every overload of the executor during pipe composition.
/** Require a predicate over analyzed plans to pass before any driver call. */
export const withPolicy = (allow: ExecutionPolicy, name = "custom") =>
  <E extends Configurable>(executor: E): NoInfer<Guarded<E>> =>
    addPolicy(allow, name)(executor) as Guarded<E>

/** Reject writes, DDL, transaction control, row locks and opaque fragments. */
export const readOnly = <E extends Configurable>(executor: E): NoInfer<Guarded<E, true>> =>
  addPolicy(
    (query) => !query.opaque && query.capabilities.every((capability) => capability === "read"),
    "readOnly"
  )(executor) as Guarded<E, true>

const filterMutations = addPolicy(
  (query) => query.unboundedMutations.every(mutation => mutation.allowAllRows === true),
  "requireMutationFilter"
)

/**
 * Reject each TRUNCATE or unfiltered UPDATE / DELETE, including nested
 * mutations, unless that statement explicitly uses Query.allowAllRows.
 * Recognizes empty filters and simple tautologies over stable operands. A passing
 * predicate can still match every row, depending on the data or SQL functions.
 */
export const requireMutationFilter = <E extends Configurable>(executor: E): NoInfer<Guarded<E, false, true>> =>
  filterMutations(executor) as Guarded<E, false, true>
