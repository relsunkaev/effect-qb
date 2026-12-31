import * as Expression from "./scalar.js"
import * as ProjectionAlias from "./projection-alias.js"
import { PresenceId } from "./presence.js"

/**
 * Flat projection metadata shared by renderers and executors.
 *
 * `path` identifies where a value should be decoded in the nested result row,
 * while `alias` is the flat SQL column alias used by the rendered query.
 */
export interface Projection {
  readonly path: readonly string[]
  readonly alias: string
  /** SQL presence bit for the enclosing optional group, omitted from application rows. */
  readonly presence?: true
}

export const sameProjection = ({ path, alias }: Projection, field: Projection) =>
  alias === field.alias && path.length === field.path.length && path.every((key, i) => key === field.path[i])

/** Selection leaf paired with its resolved projection alias. */
export interface FlattenedProjection extends Projection {
  readonly expression: Expression.Any
}

const isExpression = (value: unknown): value is Expression.Any =>
  typeof value === "object" && value !== null && Expression.TypeId in value

const projectionAliasOf = (expression: Expression.Any): string | undefined =>
  ProjectionAlias.TypeId in expression
    ? (expression as Expression.Any & {
        readonly [ProjectionAlias.TypeId]: ProjectionAlias.State
      })[ProjectionAlias.TypeId].alias
    : undefined

export const pathKeyOf = (path: readonly string[]): string => path.length === 1 && typeof path[0] === "string" ? "." + path[0] : JSON.stringify(path)

const formatProjectionPath = (path: readonly string[]): string => path.join(".")

/**
 * Flattens a nested selection object into leaf expressions with decode paths
 * and resolved SQL aliases.
 */
const collectSelection = (
  fields: FlattenedProjection[],
  selection: Record<string, unknown>,
  path: readonly string[]
): void => {
  for (const key of Object.keys(selection)) {
    const value = selection[key]
    const nextPath = path.length === 0 ? [key] : [...path, key]
    if (isExpression(value)) {
      const alias = projectionAliasOf(value) ?? (path.length === 0 ? key : nextPath.join("__"))
      fields.push(key === "$present" && PresenceId in value
        ? { path: nextPath, expression: value, alias, presence: true }
        : { path: nextPath, expression: value, alias })
      continue
    }
    collectSelection(fields, value as Record<string, unknown>, nextPath)
  }
}

export const flattenSelection = (
  selection: Record<string, unknown>,
  path: readonly string[] = []
): readonly FlattenedProjection[] => {
  const fields: FlattenedProjection[] = []
  collectSelection(fields, selection, path)
  return fields
}

/** Check aliases on all layouts and path uniqueness and prefixes on external layouts. */
export const validateProjections = (projections: readonly Projection[], fromSelection = false): void => {
  const seen = new Set<string>()
  // Object leaves already have unique, nonempty paths and cannot be prefixes.
  const pathKeys = fromSelection ? undefined : new Set<string>()
  for (const projection of projections) {
    if (projection.path.length === 0) throw new Error("Projection path cannot be empty")
    if (seen.has(projection.alias)) {
      throw new Error(`Duplicate projection alias: ${projection.alias}`)
    }
    seen.add(projection.alias)
    if (!pathKeys) continue
    const pathKey = pathKeyOf(projection.path)
    if (pathKeys.has(pathKey)) {
      throw new Error(`Duplicate projection path: ${formatProjectionPath(projection.path)}`)
    }
    pathKeys.add(pathKey)
  }
  if (!pathKeys) return
  // Check only each path's ancestors instead of comparing every pair of columns.
  for (const { path } of projections) {
    for (let length = 1; length < path.length; length++) {
      const prefix = path.slice(0, length)
      if (pathKeys.has(pathKeyOf(prefix))) {
        throw new Error(
          `Conflicting projection paths: ${formatProjectionPath(prefix)} conflicts with ${formatProjectionPath(path)}`
        )
      }
    }
  }
}

/** Write only own properties, including for names inherited from Object.prototype. */
export const setProjectionPath = (
  target: Record<string, unknown>,
  path: readonly string[],
  value: unknown
): void => {
  let current = target
  for (let i = 0; i < path.length; i++) {
    const key = path[i]!
    const leaf = i === path.length - 1
    if (leaf || !Object.hasOwn(current, key)) {
      const next = leaf ? value : {}
      if (key === "__proto__") {
        Object.defineProperty(current, key, { value: next, writable: true, enumerable: true, configurable: true })
      } else {
        current[key] = next
      }
    }
    if (!leaf) current = current[key] as Record<string, unknown>
  }
}
