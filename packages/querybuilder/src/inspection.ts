import type { IntegerInRange, IntegerOrder } from "./internal/literal-number.js"
import { analyze, type QueryAnalysis } from "./internal/query/analysis.js"
import type { QueryStatement } from "./internal/query/ast.js"
import type { KnownExtensions } from "./internal/query/inspection-types.js"
import type { Plan, StatementOfPlan } from "./internal/query/plan.js"
import { supportsFeature, type SqlFeature, type SupportedDialect } from "./internal/query/requirements.js"

export { analyze, visit, type QueryAnalysis, type QueryVisitor } from "./internal/query/analysis.js"

export type Version = readonly [major: number, minor?: number, patch?: number]

/** A known deployment. Omitted facts are unchecked, an empty extension list means none installed. */
export interface Target {
  readonly dialect: SupportedDialect
  readonly serverVersion?: Version
  readonly extensions?: readonly string[]
  /** Features excluded by a specific driver or deployment. */
  readonly disabledFeatures?: readonly SqlFeature[]
}

export type Incompatibility =
  | { readonly reason: "dialect"; readonly supported: readonly SupportedDialect[] }
  | { readonly reason: "unsupported" | "disabled"; readonly feature: SqlFeature }
  | { readonly reason: "version"; readonly feature: SqlFeature; readonly minimum: Version }
  | { readonly reason: "extension"; readonly missing: string }

// Versioned additions within the supported SQL surface. See docs/query-compilation.md.
const minimums = {
  postgres: { merge: [15] },
  mysql: { lateral: [8, 0, 14], setIntersection: [8, 0, 31], setAll: [8, 0, 31] },
  sqlite: {
    aggregateFilter: [3, 30], aggregateOrder: [3, 44],
    returning: [3, 35], fullJoin: [3, 39], rightJoin: [3, 39], joinedUpdate: [3, 33]
  }
} as const satisfies Record<SupportedDialect, Partial<Record<SqlFeature, Version>>>

const older = (actual: Version, required: Version) => {
  for (let i = 0; i < required.length; i++) {
    const delta = (actual[i] ?? 0) - required[i]!
    if (delta !== 0) return delta < 0
  }
  return false
}

/** Check a plan's declared requirements without opening a connection or evaluating its inputs. */
export const check = (analysis: QueryAnalysis, target: Target): readonly Incompatibility[] => {
  const { dialect, extensions, serverVersion, disabledFeatures } = target
  if (serverVersion && (serverVersion.length < 1 || serverVersion.length > 3 ||
      [...serverVersion].some((part) => part === undefined || !Number.isSafeInteger(part) || part < 0))) {
    throw new RangeError("Expected a server version with one to three nonnegative integer components")
  }
  const issues: Incompatibility[] = []
  const minimumFor: Partial<Record<SqlFeature, Version>> = minimums[dialect]
  for (const feature of analysis.requirements) {
    if (!supportsFeature(dialect, feature, analysis.requirements)) {
      issues.push({ reason: "unsupported", feature })
      continue
    }
    if (disabledFeatures?.includes(feature)) issues.push({ reason: "disabled", feature })
    const minimum = minimumFor[feature]
    if (minimum && serverVersion && older(serverVersion, minimum)) {
      issues.push({ reason: "version", feature, minimum })
    }
  }
  if (!analysis.dialects.includes(dialect) && !issues.some((issue) => issue.reason === "unsupported")) {
    issues.push({ reason: "dialect", supported: analysis.dialects })
  }
  if (extensions) {
    for (const missing of analysis.extensions) {
      if (!extensions.includes(missing)) issues.push({ reason: "extension", missing })
    }
  }
  return issues
}

/** Pass to Executor.withPolicy to enforce known target restrictions before contacting the driver. */
export const allows = (target: Target) => (analysis: QueryAnalysis): boolean =>
  check(analysis, target).length === 0

type VersionParts<V extends Version> = {
  [Key in keyof V]: [V[Key]] extends [undefined] ? false
    : IntegerInRange<V[Key] & number, 0, 9007199254740991>
}

type KnownVersion<T> = T extends { readonly serverVersion: infer V extends Version }
  ? false extends VersionParts<V>[number] ? never : unknown
  : unknown

type Component<V extends Version, Key> =
  Key extends keyof V ? V[Key] extends number ? V[Key] : number : 0

// Missing components are zero, matching older(). An unknown component
// keeps all orderings possible, so a runtime decision is still required.
type VersionOrder<A extends Version, B extends Version, Keys extends string[] = ["0", "1", "2"]> =
  Keys extends [infer Key, ...infer Rest extends string[]]
    ? IntegerOrder<Component<A, Key>, Component<B, Key>> extends infer Order
      ? [Order] extends [0] ? VersionOrder<A, B, Rest> : Order
      : never
    : 0

type VersionIssues<T extends Target, Limits = (typeof minimums)[T["dialect"]]> =
  T extends { readonly serverVersion: infer V extends Version }
    ? { [Feature in keyof Limits]: Limits[Feature] extends Version
        ? VersionOrder<V, Limits[Feature]> extends -1 ? Feature : never
        : never
      }[keyof Limits]
    : never

type IsUnion<Value, Whole = Value> = Value extends unknown ? [Whole] extends [Value] ? false : true : never

// Only fixed tuple positions prove a feature is disabled. A dynamic list
// may be empty, and a union member may be a different feature at runtime.
type Disabled<Features, Index extends keyof Features = Extract<keyof Features, `${number}`>> = {
  [K in Index]: true extends IsUnion<Features[K]> ? never : Features[K]
}[Index]

type Missing<P extends Plan.Any, T> = [T] extends [{ readonly extensions: readonly (infer Installed)[] }]
  ? Exclude<KnownExtensions<P>, Installed> : never

type Issues<P extends Plan.Any, T extends Target> = P extends unknown
  ? QueryStatement extends StatementOfPlan<P> ? never
    : [Extract<T["dialect"], QueryAnalysis<P>["dialects"][number]>] extends [never] ? T["dialect"]
    : Extract<QueryAnalysis<P>["requirements"][number], VersionIssues<T> | Disabled<T["disabledFeatures"]>>
      | Missing<P, T>
  : never

type Compatible<P extends Plan.Any, T extends Target> =
  [Issues<P, T>] extends [never] ? unknown : {
    readonly __effect_qb_error__: "effect-qb: query is incompatible with this deployment"
    readonly __effect_qb_incompatible__: Issues<P, T>
  }

/** A reusable query modifier for a deployment, retaining the plan’s exact result type. */
export interface TargetCheck<T extends Target> {
  <P extends Plan.Any>(plan: P & NoInfer<Compatible<P, T>>): P
}

export class IncompatibleTargetError extends Error {
  readonly _tag = "IncompatibleTargetError"
  constructor(readonly issues: readonly Incompatibility[]) {
    super("Query is incompatible with this deployment")
  }
}

/**
 * Pass as the last query modifier before rendering or executing. Known
 * incompatibilities fail type checking. Dynamic facts use the same runtime
 * checks as the executor policy, without connecting to a database.
 */
export const forTarget = <const T extends Target>(target: T & NoInfer<KnownVersion<T>>): TargetCheck<T> =>
  <P extends Plan.Any>(plan: P): P => {
    const issues = check(analyze<P>(plan), target)
    if (issues.length) throw new IncompatibleTargetError(issues)
    return plan
  }
