import * as ExpressionAst from "../expression-ast.js"
import * as Expression from "../scalar.js"
import type { JsonPathInput } from "../query/dsl-json-types.js"
import * as JsonPath from "./path.js"

const isObjectLike = (value: unknown): value is object =>
  (typeof value === "object" || typeof value === "function") && value !== null

export const isExpression = (value: unknown): value is Expression.Any =>
  isObjectLike(value) && Expression.TypeId in value

const isPath = (value: unknown): value is JsonPath.Path<any> =>
  isObjectLike(value) && JsonPath.TypeId in value

const isSegment = (value: unknown): value is JsonPath.CanonicalSegment =>
  isObjectLike(value) && JsonPath.SegmentTypeId in value

export const isTarget = (value: unknown): value is JsonPathInput =>
  isPath(value) || isSegment(value)

export const normalizeSegment = <Segment extends JsonPath.CanonicalSegment>(
  segment: Segment
): Segment => {
  switch (segment.kind) {
    case "key":
      return JsonPath.key(segment.key) as Segment
    case "index":
      return JsonPath.index(segment.index) as Segment
    case "wildcard":
      return JsonPath.wildcard() as Segment
    case "slice":
      return JsonPath.slice(segment.start, segment.end) as Segment
    case "descend":
      return JsonPath.descend() as Segment
  }
}

export const normalizeTarget = <Target extends JsonPathInput>(
  target: Target
): Target =>
  isPath(target)
    ? JsonPath.path(...target.segments.map(normalizeSegment)) as Target
    : normalizeSegment(target as JsonPath.CanonicalSegment) as unknown as Target

export const normalizeTargetPath = (target: JsonPathInput) =>
  isPath(target)
    ? JsonPath.path(...target.segments.map(normalizeSegment))
    : JsonPath.path(normalizeSegment(target))

const accessKinds = new Set<string>([
  "jsonGet",
  "jsonPath",
  "jsonAccess",
  "jsonTraverse",
  "jsonGetText",
  "jsonPathText",
  "jsonAccessText",
  "jsonTraverseText"
])

export const accessSegments = (value: Expression.Any) => {
  const segments: JsonPath.CanonicalSegment[] = []
  let base = value
  while (isExpression(base)) {
    const ast = (base as Expression.Any & { readonly [ExpressionAst.TypeId]?: ExpressionAst.Any })[ExpressionAst.TypeId]
    if (!ast || !accessKinds.has(ast.kind) || !("base" in ast) || !isExpression(ast.base) ||
      !("segments" in ast) || !Array.isArray(ast.segments)) break
    segments.unshift(...ast.segments.map(normalizeSegment))
    base = ast.base
  }
  return { base, segments }
}

export const accessPathOf = (value: Expression.Any) => {
  const { base, segments } = accessSegments(value)
  return segments.length === 0 ? undefined : { base, path: JsonPath.path(...segments) }
}

export type JsonAccessExpression = {
  readonly [ExpressionAst.TypeId]: ExpressionAst.JsonAccessNode<ExpressionAst.JsonAccessKind, any, any>
}

// A path may be either a destination or a replacement. Keep objects with
// additional fields as data even when TypeScript's excess-property check
// does not apply (e.g. an object passed through a variable).
export type MutationOptions<Next, Options, Flag extends string, Value extends boolean> = Options & (
  Next extends JsonAccessExpression
    ? keyof Options extends Flag ? Readonly<Record<Flag, Value>> : never
    : Readonly<Partial<Record<Flag, Value>>>
)

type Mutation = "Json.set" | "Json.insert" | "Jsonb.set" | "Jsonb.insert"

// Only an options object containing the operation's flag selects a pipe
// when the first argument could also be a destination. A third argument
// (including explicit undefined) disambiguates writing that object as data.
const isOptions = (operation: Mutation, first: Expression.Any, value: unknown): boolean => {
  if (value === undefined) return true
  if (!isObjectLike(value) || isExpression(value) || Array.isArray(value)) return false
  if (accessPathOf(first) === undefined) return !isTarget(value)
  const keys = Object.keys(value)
  const key = operation.endsWith(".set") ? "createMissing" : "insertAfter"
  return keys.length === 1 && keys[0] === key && typeof Reflect.get(value, key) === "boolean"
}

/** Resolve the direct, property-path and piped forms before calling the dialect DSL. */
export const pathMutation = (operation: Mutation, build: (...args: never[]) => unknown) => {
  const mutate = build as (base: Expression.Any, path: JsonPathInput, next: unknown, options: unknown) => unknown
  const atAccess = (base: Expression.Any, next: unknown, options: unknown) => {
    const access = accessPathOf(base)
    if (!access) throw new Error(`${operation} requires a piped JSON path or an explicit target`)
    return mutate(access.base, access.path, next, options)
  }
  return (...args: readonly unknown[]) => {
    const [first, second, third, fourth] = args
    if (args.length === 1 || (args.length === 2 && (!isExpression(first) || isOptions(operation, first, second)))) {
      return (base: Expression.Any) => atAccess(base, first, second)
    }
    if (!isExpression(first)) throw new Error(`${operation} requires a JSON expression`)
    return isTarget(second)
      ? mutate(first, normalizeTarget(second), third, fourth)
      : atAccess(first, second, third)
  }
}
