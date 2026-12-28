import { pipeArguments, type Pipeable } from "effect/Pipeable"
import type { NonEmptyStringInput } from "../internal/table-options.js"

export const SequenceTypeId: unique symbol = Symbol.for("effect-qb/SchemaManagement/Sequence")

type Integer = number | bigint | `${bigint}`
type SequenceType = "smallint" | "integer" | "bigint"

export interface SequenceOptions {
  readonly dataType?: SequenceType
  readonly increment?: Integer
  readonly min?: Integer
  readonly max?: Integer
  /** Initial value for a new sequence. Changing this never restarts a live counter. */
  readonly start?: Integer
  readonly cache?: Integer
  readonly cycle?: boolean
  /** Set false for a sequence owned outside the declaration set. */
  readonly managed?: boolean
}

/** PostgreSQL sequence configuration. Counters are mutable data, never schema. */
export interface SequenceModel {
  readonly kind: "sequence"
  readonly name: string
  readonly schemaName?: string
  readonly dataType: SequenceType
  readonly increment: string
  readonly min: string
  readonly max: string
  readonly start: string
  readonly cache: string
  readonly cycle: boolean
  readonly managed: boolean
}

export interface SequenceDefinition<
  Name extends string = string,
  SchemaName extends string | undefined = undefined
> extends Pipeable {
  readonly name: Name
  readonly schemaName: SchemaName
  readonly [SequenceTypeId]: Omit<SequenceModel, "name" | "schemaName"> & {
    readonly name: Name
    readonly schemaName: SchemaName
  }
  readonly qualifiedName: () => SchemaName extends string
    ? SchemaName extends "public" ? Name : `${SchemaName}.${Name}`
    : Name
}

export type AnySequenceDefinition = SequenceDefinition<string, string | undefined>

const limits = {
  smallint: [-32768n, 32767n],
  integer: [-2147483648n, 2147483647n],
  bigint: [-9223372036854775808n, 9223372036854775807n]
} as const

const integer = (value: string | number | bigint, key: string): bigint => {
  if (!(typeof value === "bigint" || Number.isSafeInteger(value) ||
      (typeof value === "string" && /^-?\d{1,19}$/.test(value)))) {
    throw new TypeError(`Invalid PostgreSQL sequence ${key}. Use a safe integer, bigint or decimal integer string.`)
  }
  const n = BigInt(value)
  if (n < limits.bigint[0] || n > limits.bigint[1]) {
    throw new RangeError(`PostgreSQL sequence ${key} exceeds bigint range`)
  }
  return n
}

export const normalizeSequenceOptions = (
  options: SequenceOptions | SequenceModel = {}
): Omit<SequenceModel, "kind" | "name" | "schemaName"> => {
  const { dataType = "bigint", cycle = false, managed = true } = options
  if (typeof dataType !== "string" || !Object.hasOwn(limits, dataType) ||
      typeof cycle !== "boolean" || typeof managed !== "boolean") {
    throw new TypeError("Invalid PostgreSQL sequence options")
  }
  const [low, high] = limits[dataType]
  const increment = integer(options.increment ?? 1, "increment")
  const min = integer(options.min ?? (increment > 0n ? 1 : low), "min")
  const max = integer(options.max ?? (increment > 0n ? high : -1), "max")
  const start = integer(options.start ?? (increment > 0n ? min : max), "start")
  const cache = integer(options.cache ?? 1, "cache")
  if (increment === 0n) throw new RangeError("PostgreSQL sequence increment cannot be zero")
  if (min < low || max > high || min >= max) throw new RangeError("Invalid PostgreSQL sequence bounds")
  if (start < min || start > max) throw new RangeError("PostgreSQL sequence start is outside its bounds")
  if (cache < 1n) throw new RangeError("PostgreSQL sequence cache must be positive")
  return {
    dataType, cycle, managed, increment: String(increment), min: String(min),
    max: String(max), start: String(start), cache: String(cache)
  }
}

const SequenceProto = {
  pipe(this: Pipeable) {
    return pipeArguments(this, arguments)
  },
  qualifiedName(this: AnySequenceDefinition) {
    return this.schemaName === undefined || this.schemaName === "public"
      ? this.name
      : `${this.schemaName}.${this.name}`
  }
}

export function sequence<Name extends string>(
  name: NonEmptyStringInput<Name>,
  options?: SequenceOptions
): SequenceDefinition<Name, undefined>
export function sequence<Name extends string, SchemaName extends string>(
  name: NonEmptyStringInput<Name>,
  schemaName: NonEmptyStringInput<SchemaName>,
  options?: SequenceOptions
): SequenceDefinition<Name, SchemaName>
export function sequence(
  name: string,
  schemaOrOptions?: string | SequenceOptions,
  options?: SequenceOptions
): AnySequenceDefinition {
  const schemaName = typeof schemaOrOptions === "string" ? schemaOrOptions : undefined
  if (name.length === 0 || name.includes("\0") || schemaName === "" || schemaName?.includes("\0")) {
    throw new TypeError("Invalid PostgreSQL sequence name")
  }
  const model: AnySequenceDefinition[typeof SequenceTypeId] = {
    kind: "sequence", name, schemaName,
    ...normalizeSequenceOptions(typeof schemaOrOptions === "object" ? schemaOrOptions : options)
  }
  return Object.assign(Object.create(SequenceProto), { name, schemaName, [SequenceTypeId]: model })
}

export const isSequenceDefinition = (value: unknown): value is AnySequenceDefinition =>
  typeof value === "object" && value !== null && SequenceTypeId in value

export const toSequenceModel = (value: AnySequenceDefinition): SequenceModel => {
  const { schemaName, ...model } = value[SequenceTypeId]
  return schemaName === undefined ? model : { ...model, schemaName }
}
