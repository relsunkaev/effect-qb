import type { DbType } from "../scalar.js"

export const runtimeTag = (dbType: DbType.Any): DbType.Any["runtime"] => {
  if ("variant" in dbType) {
    if (dbType.variant === "json") return "json"
    if (dbType.variant === "enum" || dbType.variant === "set") return "string"
  }
  return dbType.runtime
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const localDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/

export const isValidLocalDateString = (value: string): boolean => {
  const match = localDatePattern.exec(value)
  if (match === null) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(Date.UTC(year, month - 1, day))
  parsed.setUTCFullYear(year)
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
}

export const localTimePattern = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/

// Both patterns capture two unsigned digits for each component.
const validHourMinute = (match: RegExpExecArray) => Number(match[1]) < 24 && Number(match[2]) < 60

export const isValidLocalTimeString = (value: string): boolean => {
  const match = localTimePattern.exec(value)
  return match !== null && validHourMinute(match) && Number(match[3]) < 60
}

const offsetPattern = /^[+-](\d{2}):(\d{2})$/

const isValidOffset = (value: string): boolean => {
  if (value === "Z") return true
  const match = offsetPattern.exec(value)
  return match !== null && validHourMinute(match)
}

export const offsetTimePattern = /^(\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})$/

export const isValidOffsetTimeString = (value: string): boolean => {
  const match = offsetTimePattern.exec(value)
  return match !== null &&
    isValidLocalTimeString(match[1]!) &&
    isValidOffset(match[2]!)
}

export const localDateTimePattern = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/

export const isValidLocalDateTimeString = (value: string): boolean => {
  const match = localDateTimePattern.exec(value)
  return match !== null &&
    isValidLocalDateString(match[1]!) &&
    isValidLocalTimeString(match[2]!)
}

export const instantPattern = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})$/

export const isValidInstantString = (value: string): boolean => {
  const match = instantPattern.exec(value)
  return match !== null &&
    isValidLocalDateString(match[1]!) &&
    isValidLocalTimeString(match[2]!) &&
    isValidOffset(match[3]!)
}

export const canonicalizeBigIntString = (input: string): string => {
  const trimmed = input.trim()
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error("Expected an integer-like bigint value")
  }
  return BigInt(trimmed).toString()
}

export const isCanonicalBigIntString = (value: string): boolean => {
  try {
    return canonicalizeBigIntString(value) === value
  } catch {
    return false
  }
}

export const canonicalizeDecimalString = (input: string): string => {
  const trimmed = input.trim()
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(trimmed)
  if (match === null) {
    throw new Error("Expected a decimal string")
  }
  const sign = match[1] === "-" ? "-" : ""
  const integer = match[2]!.replace(/^0+(?=\d)/, "") || "0"
  const fraction = (match[3] ?? "").replace(/0+$/, "")
  if (fraction.length === 0) {
    if (integer === "0") {
      return "0"
    }
    return `${sign}${integer}`
  }
  return `${sign}${integer}.${fraction}`
}

export const isCanonicalDecimalString = (value: string): boolean => {
  try {
    return canonicalizeDecimalString(value) === value
  } catch {
    return false
  }
}
