import type * as Effect from "effect/Effect"
import type { InputName } from "../../statement.js"
import type { ParameterEncodingError } from "../compiler.js"
import type { DriverResult } from "../executor.js"
import type * as Query from "../query/plan.js"
import type { RowDecodeError } from "../row-decoder.js"

/** An unclassified stream may buffer all its rows. Only the producer can
 * declare incremental delivery. Cursor lifetimes remain transaction-scoped. */
const modes = ["buffered", "driver", "incremental", "cursor", "transaction-cursor"] as const
export type Streaming = typeof modes[number]

export const streamingMode = (value: Streaming = "driver"): Streaming => {
  if (!modes.includes(value)) throw new TypeError("Unknown driver streaming mode")
  return value
}

type Metadata = Omit<DriverResult, "rows">
export interface Transport {
  readonly streaming: Streaming
  readonly metadata: Metadata | "builtin"
}

export interface Builtin<S extends Streaming> {
  readonly streaming: S
  readonly metadata: "builtin"
}

export interface Buffered<Error> {
  readonly streaming: "buffered"
  readonly metadata: {}
  readonly externalError: Error
}

export interface DriverTransport<D, Error = never> {
  readonly externalError: Error
  readonly streaming: D extends { readonly streaming: infer S extends Streaming } ? S
    : "streaming" extends keyof D ? Extract<D["streaming"], Streaming> | "driver" : "driver"
  readonly metadata: D extends { executeResult(...args: any[]): Effect.Effect<infer R, any, any> }
    ? Pick<R, Extract<keyof Metadata, keyof R>>
    : "executeResult" extends keyof D ? Metadata : {}
}

type BuiltinMetadata<D extends string, P extends Query.Plan.Any> =
  Query.StatementOfPlan<P> extends "insert" | "update" | "delete" | "merge"
    ? D extends "postgres" ? { readonly affectedRows?: number }
    : D extends "mysql" ? { readonly affectedRows?: number } &
      (Query.StatementOfPlan<P> extends "insert" ? { readonly insertId?: number | string } : {})
    : {}
  : {}

/** Result rows and mutation metadata are independent. In particular,
 * RETURNING rows do not guarantee the driver emitted a count. */
export type Result<D extends string, T extends Transport, P extends Query.Plan.Any> =
  { readonly rows: Query.ResultRows<P> } &
  (T["metadata"] extends "builtin" ? BuiltinMetadata<D, P> : Exclude<T["metadata"], "builtin">)

// Unvalidated JavaScript callers can supply an unexpected name, or an input
// that is not an object at all. Only slot-specific errors have a known key.
type ParameterKey<Input> = unknown extends Input ? string : Input extends unknown ? InputName<Input> : never
export type ParameterError<Input> = ParameterEncodingError & (
  | { readonly reason: "unexpected" }
  | { readonly reason: "invalid"; readonly parameter: "" | ParameterKey<Input> }
  | { readonly reason: "missing"; readonly parameter: ParameterKey<Input> }
)

type Path<P extends Query.Plan.Any> = P extends { readonly _projectionPath: infer Path extends readonly string[] }
  ? Path : ProjectionPath<Query.SelectionOfPlan<P>>

export type ProjectionPath<Selection> = 0 extends 1 & Selection ? readonly string[]
  : Query.SelectionProjectionEntries<Selection> extends infer Entry
    ? Entry extends { readonly path: infer Path extends readonly string[] } ? Readonly<Path> : never
    : never

export type RefinedError<P extends Query.Plan.Any, Input, Error> =
  Error extends ParameterEncodingError ? [Input] extends [void] ? never : ParameterError<Input>
  : Error extends RowDecodeError ? [Path<P>] extends [never] ? never
    : Error & { readonly projection: { readonly path: Path<P> } }
  : Error
