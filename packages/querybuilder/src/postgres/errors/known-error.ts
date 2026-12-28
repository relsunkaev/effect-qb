import {
  getPostgresErrorDescriptor,
  type PostgresErrorDescriptor,
  type PostgresPrimaryFields,
  type PostgresSqlStateCode
} from "./catalog.js"
import { PostgresKnownErrorClass, type PostgresKnownErrorArgs } from "./types.js"

export interface PostgresErrorForCode<Code extends PostgresSqlStateCode> extends PostgresKnownErrorClass {
  readonly code: Code
  readonly _tag: PostgresErrorDescriptor<Code>["tag"]
  readonly condition: PostgresErrorDescriptor<Code>["condition"]
  readonly classCode: PostgresErrorDescriptor<Code>["classCode"]
  readonly className: PostgresErrorDescriptor<Code>["className"]
  readonly primaryFields: PostgresPrimaryFields<Code>
}

export type KnownPostgresErrorByCode<Code extends PostgresSqlStateCode> =
  { [C in PostgresSqlStateCode]: PostgresErrorForCode<C> }[Code]

type Constructor = new (args: PostgresKnownErrorArgs) => PostgresKnownErrorClass

// Conditions repeated in later SQLSTATE classes historically carry a code suffix.
const repeated = new Set<PostgresSqlStateCode>(["22001", "38002", "38003", "38004", "39004"])

const makeClass = <Code extends PostgresSqlStateCode>(
  { code, tag, condition, classCode, className, primaryFields }: PostgresErrorDescriptor<Code>
): new (args: PostgresKnownErrorArgs) => PostgresErrorForCode<Code> => {
  const ErrorClass = class extends PostgresKnownErrorClass {
    override readonly _tag = tag
    override readonly code = code
    override readonly condition = condition
    override readonly classCode = classCode
    override readonly className = className
    override readonly primaryFields = primaryFields as PostgresPrimaryFields<Code>
  }
  const name = condition.split("_").map(word => word[0]!.toUpperCase() + word.slice(1)).join("") + "Error"
  Object.defineProperty(ErrorClass, "name", { value: repeated.has(code) ? name + "_" + code : name, configurable: true })
  return ErrorClass
}

// Eagerly export the public constructor for instanceof. Allocate others only on first failure.
export const SerializationFailureError = makeClass(getPostgresErrorDescriptor("40001"))
export type SerializationFailureError = InstanceType<typeof SerializationFailureError>

const classes = new Map<PostgresSqlStateCode, Constructor>([["40001", SerializationFailureError]])

export const knownError = (descriptor: PostgresErrorDescriptor, args: PostgresKnownErrorArgs) => {
  let ErrorClass = classes.get(descriptor.code)
  if (!ErrorClass) {
    ErrorClass = makeClass(descriptor)
    classes.set(descriptor.code, ErrorClass)
  }
  return new ErrorClass(args) as KnownPostgresErrorByCode<PostgresSqlStateCode>
}
