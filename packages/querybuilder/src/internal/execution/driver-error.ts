// Keep the public predicates independent of the (large) runtime catalogs.
// A code or tag on an application error is not evidence of a driver failure.
const DriverError = Symbol.for("effect-qb/DriverError")

export const markDriverError = <E extends object>(error: E): E =>
  Object.defineProperty(error, DriverError, { value: true })

export const isDriverError = (error: unknown): error is {
  readonly _tag: string
  readonly code?: string
  readonly symbol?: string
  readonly number?: string
  readonly errno?: number
  readonly raw?: { readonly errno?: string | number }
  readonly cause?: unknown
} => typeof error === "object" && error !== null && Object.hasOwn(error, DriverError)

/** Drill through tagged SQL wrappers, stopping at cycles in arbitrary driver data. */
export const unwrapDriverCause = (cause: unknown): unknown => {
  const seen = new Set<unknown>()
  let current = cause
  while (typeof current === "object" && current !== null && "_tag" in current && "cause" in current) {
    if (seen.has(current)) break
    seen.add(current)
    current = current.cause
  }
  return current
}
