import { isDomain, isArray, isComposite } from "../datatypes/guards.js"
import type * as Expression from "../scalar.js"
import type { RuntimeTag } from "../datatypes/shape.js"
import {
  canonicalizeBigIntString,
  canonicalizeDecimalString,
  isValidInstantString,
  isValidLocalDateString,
  isValidLocalDateTimeString,
  isValidLocalTimeString,
  isValidOffsetTimeString
} from "./value.js"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const pad = (value: number, width = 2): string => value.toString().padStart(width, "0")

const validDate = (value: Date): Date => {
  if (Number.isNaN(value.getTime())) {
    throw new Error("Expected a valid Date value")
  }
  return value
}

const formatLocalDate = (value: Date): string =>
  `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`

const formatLocalTime = (value: Date): string => {
  const milliseconds = value.getUTCMilliseconds()
  const base = `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`
  return milliseconds === 0 ? base : `${base}.${pad(milliseconds, 3)}`
}

const formatLocalDateTime = (value: Date): string => {
  const milliseconds = value.getUTCMilliseconds()
  const base = `${formatLocalDate(value)}T${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`
  return milliseconds === 0 ? base : `${base}.${pad(milliseconds, 3)}`
}

const runtimeTagOfBaseDbType = (
  dbType: Expression.DbType.Base<string, string>
): RuntimeTag | undefined => {
  return dbType.runtime
}

const expectString = (value: unknown, label: string): string => {
  if (typeof value === "string") {
    return value
  }
  throw new Error(`Expected ${label} as string`)
}

const finiteNumberStringPattern = /^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:[eE][+-]?\d+)?$/

const normalizeNumber = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    const parsed = finiteNumberStringPattern.test(trimmed)
      ? Number(trimmed)
      : Number.NaN
    if (Number.isFinite(parsed)) {
      return parsed
    }
  }
  if (typeof value === "bigint" && Number.isSafeInteger(Number(value))) {
    return Number(value)
  }
  throw new Error("Expected a finite numeric value")
}

const normalizeBoolean = (value: unknown): boolean => {
  if (typeof value === "boolean") {
    return value
  }
  if (typeof value === "number") {
    if (value === 1) {
      return true
    }
    if (value === 0) {
      return false
    }
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()
    if (normalized === "true" || normalized === "t" || normalized === "1") {
      return true
    }
    if (normalized === "false" || normalized === "f" || normalized === "0") {
      return false
    }
  }
  throw new Error("Expected a boolean-like value")
}

const normalizeBigIntString = (value: unknown): string => {
  if (typeof value === "bigint") {
    return value.toString()
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value).toString()
  }
  if (typeof value === "string") {
    return canonicalizeBigIntString(value)
  }
  throw new Error("Expected an integer-like bigint value")
}

const normalizeDecimalString = (value: unknown): string => {
  if (typeof value === "string") {
    return canonicalizeDecimalString(value)
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const rendered = String(value)
    if (/[eE]/.test(rendered)) {
      throw new Error("Scientific notation is not a supported decimal runtime")
    }
    return canonicalizeDecimalString(rendered)
  }
  throw new Error("Expected a decimal-like value")
}

const normalizeLocalDate = (value: unknown): string => {
  if (value instanceof Date) {
    return formatLocalDate(validDate(value))
  }
  const raw = expectString(value, "local date").trim()
  if (isValidLocalDateString(raw)) {
    return raw
  }
  const canonicalInstant = raw.replace(" ", "T").replace(/z$/, "Z")
  if (isValidInstantString(canonicalInstant)) {
    const parsed = new Date(canonicalInstant)
    if (!Number.isNaN(parsed.getTime())) {
      return formatLocalDate(parsed)
    }
  }
  throw new Error("Expected a local-date value")
}

const normalizeLocalTime = (value: unknown): string => {
  if (value instanceof Date) {
    return formatLocalTime(validDate(value))
  }
  const raw = expectString(value, "local time").trim()
  if (isValidLocalTimeString(raw)) {
    return raw
  }
  throw new Error("Expected a local-time value")
}

const normalizeOffsetTime = (value: unknown): string => {
  if (value instanceof Date) {
    return `${formatLocalTime(validDate(value))}Z`
  }
  const raw = expectString(value, "offset time").trim()
  const canonical = raw
    .replace(/([+-]\d{2})$/, "$1:00")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
  if (isValidOffsetTimeString(canonical)) {
    return canonical
  }
  throw new Error("Expected an offset-time value")
}

const normalizeLocalDateTime = (value: unknown): string => {
  if (value instanceof Date) {
    return formatLocalDateTime(validDate(value))
  }
  const raw = expectString(value, "local datetime").trim()
  const canonicalLocalDateTime = raw.replace(" ", "T")
  if (isValidLocalDateTimeString(canonicalLocalDateTime)) {
    return canonicalLocalDateTime
  }
  const canonicalInstant = raw.replace(" ", "T").replace(/z$/, "Z")
  if (isValidInstantString(canonicalInstant)) {
    const parsed = new Date(canonicalInstant)
    if (!Number.isNaN(parsed.getTime())) {
      return formatLocalDateTime(parsed)
    }
  }
  throw new Error("Expected a local-datetime value")
}

const normalizeInstant = (value: unknown): string => {
  if (value instanceof Date) {
    return validDate(value).toISOString()
  }
  const raw = expectString(value, "instant").trim()
  if (!/[zZ]|[+-]\d{2}:\d{2}$/.test(raw)) {
    throw new Error("Instant values require a timezone offset")
  }
  const canonicalInstant = raw.replace(" ", "T").replace(/z$/, "Z")
  if (!isValidInstantString(canonicalInstant)) {
    throw new Error("Expected an ISO instant value")
  }
  const parsed = new Date(canonicalInstant)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Expected an ISO instant value")
  }
  return parsed.toISOString()
}

const normalizeYear = (value: unknown): string => {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 9999) {
    return pad(value, 4)
  }
  const raw = expectString(value, "year").trim()
  if (/^\d{4}$/.test(raw)) {
    return raw
  }
  throw new Error("Expected a four-digit year")
}

const normalizeBytes = (value: unknown): Uint8Array => {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value)
  }
  const BufferConstructor = (globalThis as {
    readonly Buffer?: abstract new (...args: never[]) => Uint8Array
  }).Buffer
  if (BufferConstructor !== undefined && value instanceof BufferConstructor) {
    return new Uint8Array(value)
  }
  throw new Error("Expected a byte array value")
}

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
      return isPlainRecord(value) && Object.values(value).every(isJsonValue)
    default:
      return false
  }
}

const normalizeJson = (value: unknown): unknown => {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value)
      if (isJsonValue(parsed)) {
        return parsed
      }
      throw new Error("Parsed JSON value is not a valid JSON runtime")
    } catch (error) {
      if (error instanceof SyntaxError) {
        return value
      }
      throw error
    }
  }
  if (isJsonValue(value)) {
    return value
  }
  throw new Error("Expected a JSON value")
}

export const normalizeDbValue = (
  dbType: Expression.DbType.Any,
  value: unknown
): unknown => {
  if (value === null) {
    return null
  }
  if (isDomain(dbType)) {
    return normalizeDbValue(dbType.base, value)
  }
  if (isArray(dbType)) {
    if (!Array.isArray(value)) {
      throw new Error("Expected an array value")
    }
    return value.map((entry) => normalizeDbValue(dbType.element, entry))
  }
  if (isComposite(dbType)) {
    if (!isRecord(value)) {
      throw new Error("Expected a record value")
    }
    const normalized: Record<string, unknown> = {}
    for (const [key, fieldDbType] of Object.entries(dbType.fields)) {
      if (key in value) {
        normalized[key] = normalizeDbValue(fieldDbType, value[key])
      }
    }
    return normalized
  }
  if ("variant" in dbType && dbType.variant === "json") {
    return normalizeJson(value)
  }
  if ("variant" in dbType && (dbType.variant === "enum" || dbType.variant === "set")) {
    return expectString(value, "text")
  }
  switch (runtimeTagOfBaseDbType(dbType)) {
    case "string":
      return expectString(value, "text")
    case "number":
      return normalizeNumber(value)
    case "bigintString":
      return normalizeBigIntString(value)
    case "boolean":
      return normalizeBoolean(value)
    case "json":
      return normalizeJson(value)
    case "localDate":
      return normalizeLocalDate(value)
    case "localTime":
      return normalizeLocalTime(value)
    case "offsetTime":
      return normalizeOffsetTime(value)
    case "localDateTime":
      return normalizeLocalDateTime(value)
    case "instant":
      return normalizeInstant(value)
    case "year":
      return normalizeYear(value)
    case "decimalString":
      return normalizeDecimalString(value)
    case "bytes":
      return normalizeBytes(value)
    case "array":
      if (!Array.isArray(value)) {
        throw new Error("Expected an array value")
      }
      return value
    case "record":
      if (!isRecord(value)) {
        throw new Error("Expected a record value")
      }
      return value
    case "null":
      return null
    case "unknown":
    case undefined:
      return value
  }
}
