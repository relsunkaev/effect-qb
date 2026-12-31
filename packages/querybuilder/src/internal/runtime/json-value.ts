export const isJsonValue = (value: unknown): boolean => {
  if (value === null) {
    return true
  }
  switch (typeof value) {
    case "string":
    case "boolean":
      return true
    case "number":
      return Number.isFinite(value)
    case "object":
      if (Array.isArray(value)) {
        // Array.every skips holes, which JSON.stringify replaces with null.
        for (const item of value) if (!isJsonValue(item)) return false
        return true
      }
      const prototype = Object.getPrototypeOf(value)
      return (prototype === Object.prototype || prototype === null) && Object.values(value).every(isJsonValue)
    default:
      return false
  }
}

// JSON.stringify silently rewrites non-finite numbers to null and omits
// undefined properties. Validate both fixed literals and bound inputs.
export const encodeJson = (value: unknown): string => {
  if (!isJsonValue(value)) throw new TypeError("Expected a JSON value")
  return JSON.stringify(value)
}
