import type { QueryAnalysis } from "./internal/query/analysis.js"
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
const minimums: Record<SupportedDialect, Partial<Record<SqlFeature, Version>>> = {
  postgres: { merge: [15] },
  mysql: { lateral: [8, 0, 14], setIntersection: [8, 0, 31], setAll: [8, 0, 31] },
  sqlite: {
    aggregateFilter: [3, 30], aggregateOrder: [3, 44],
    returning: [3, 35], fullJoin: [3, 39], rightJoin: [3, 39], joinedUpdate: [3, 33]
  }
}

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
  for (const feature of analysis.requirements) {
    if (!supportsFeature(dialect, feature, analysis.requirements)) {
      issues.push({ reason: "unsupported", feature })
      continue
    }
    if (disabledFeatures?.includes(feature)) issues.push({ reason: "disabled", feature })
    const minimum = minimums[dialect][feature]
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
