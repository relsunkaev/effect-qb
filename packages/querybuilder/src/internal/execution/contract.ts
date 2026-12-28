import type * as Effect from "effect/Effect"
import type { Pipeable } from "effect/Pipeable"
import type * as Stream from "effect/Stream"
import type { ExactInput, Statement } from "../../statement.js"
import type { BoundQuery, CompiledStatement } from "../compiler.js"
import type * as Query from "../query/plan.js"
import type { FlatRow } from "../row-decoder.js"
import type { ExecutionResult, PreparedQuery } from "../executor.js"
import type { QueryPolicyError, Settings } from "./options.js"

export const Config: unique symbol = Symbol.for("effect-qb/Executor/Config")

interface Contract {
  readonly dialect: string
  readonly error: unknown
  readonly readError: unknown
  readonly context: unknown
  readonly readOnly: boolean
  readonly explain: unknown
}

export interface Configurable extends Pipeable {
  readonly [Config]: {
    readonly types?: Contract
    readonly configure: (update: (settings: Settings) => Settings) => Configurable
  }
}

type Plan = Query.Plan.Any

type Accepts<C extends Contract, P extends Plan> = C["readOnly"] extends true
  ? Exclude<Query.CapabilitiesOfPlan<P>, "read"> extends never ? unknown : never
  : unknown

type Compatible<C extends Contract, P extends Plan> =
  Query.DialectCompatiblePlan<P, C["dialect"]> & Accepts<C, P>

type Readable<P extends Plan> =
  Exclude<Query.CapabilitiesOfPlan<P>, "read" | "locking" | "opaque"> extends never ? unknown : never

export type ErrorFor<P extends Plan, ReadError, Error> =
  [Readable<P>] extends [never] ? Error : ReadError

type Failure<C extends Contract, P extends Plan> = ErrorFor<P, C["readError"], C["error"]>

type Bound<C extends Contract, P extends Plan> = [C["explain"]] extends [never] ? never
  : BoundQuery<P, C["dialect"]> & Accepts<C, P>

type Streamable<P extends Plan, Prepared> =
  [Readable<P>] extends [never] ? Omit<Prepared, "stream"> : Prepared

/** A reusable SQL shape, bound independently when each effect or stream runs. */
export interface PreparedStatement<Input, Row, Error, Context> {
  execute<S extends Input>(input: ExactInput<Input, S>): Effect.Effect<readonly Row[], Error, Context>
  executeResult<S extends Input>(input: ExactInput<Input, S>): Effect.Effect<ExecutionResult<Row>, Error, Context>
  stream<S extends Input>(input: ExactInput<Input, S>): Stream.Stream<Row, Error, Context>
}

type Prepared<C extends Contract, P extends Plan, Input = void> = Streamable<P,
  [Input] extends [void]
    ? PreparedQuery<Query.ResultRow<P>, Failure<C, P>, C["context"]>
    : PreparedStatement<Input, Query.ResultRow<P>, Failure<C, P>, C["context"]>
>

interface Operations<C extends Contract> extends Configurable {
  readonly [Config]: Configurable[typeof Config] & { readonly types?: C }
  readonly dialect: C["dialect"]
  execute<P extends Plan>(query: Bound<C, P>): Effect.Effect<Query.ResultRows<P>, Failure<C, P>, C["context"]>
  execute<P extends Plan>(plan: Compatible<C, P>): Effect.Effect<Query.ResultRows<P>, Failure<C, P>, C["context"]>
  executeResult<P extends Plan>(query: Bound<C, P>): Effect.Effect<ExecutionResult<Query.ResultRow<P>>, Failure<C, P>, C["context"]>
  executeResult<P extends Plan>(plan: Compatible<C, P>): Effect.Effect<ExecutionResult<Query.ResultRow<P>>, Failure<C, P>, C["context"]>
  prepare<Input, P extends Plan>(
    statement: [C["explain"]] extends [never] ? never
      : (Statement<Input, P> | CompiledStatement<Input, P, C["dialect"]>) & { readonly plan: Compatible<C, P> }
  ): Prepared<C, P, Input>
  prepare<P extends Plan>(query: Bound<C, P>): Prepared<C, P>
  prepare<P extends Plan>(plan: Compatible<C, P>): Prepared<C, P>
  stream<P extends Plan>(query: Bound<C, P> & Readable<P>): Stream.Stream<Query.ResultRow<P>, Failure<C, P>, C["context"]>
  stream<P extends Plan>(plan: Compatible<C, P> & Readable<P>): Stream.Stream<Query.ResultRow<P>, Failure<C, P>, C["context"]>
}

interface Explain<C extends Contract> {
  explain<P extends Plan>(
    plan: Bound<C, P> & Readable<P>,
    ...options: C["explain"] extends undefined ? [] : [options?: C["explain"]]
  ): Effect.Effect<ReadonlyArray<FlatRow>, Failure<C, P>, C["context"]>
  explain<P extends Plan>(
    plan: Compatible<C, P> & Readable<P>,
    ...options: C["explain"] extends undefined ? [] : [options?: C["explain"]]
  ): Effect.Effect<ReadonlyArray<FlatRow>, Failure<C, P>, C["context"]>
}

type Api<C extends Contract> = Operations<C> & ([C["explain"]] extends [never] ? {} : Explain<C>)

/** Executors keep their driver context and narrow failures for read-only plans. */
export type Executor<
  Dialect extends string = string,
  Error = never,
  Context = never,
  ReadError = Error,
  ExplainOptions = never
> = Api<{
  readonly dialect: Dialect
  readonly error: Error
  readonly readError: ReadError
  readonly context: Context
  readonly readOnly: false
  readonly explain: ExplainOptions
}>

type Restricted<C extends Contract, ReadOnly extends boolean> = Api<{
  readonly dialect: C["dialect"]
  readonly error: C["error"] | QueryPolicyError
  readonly readError: C["readError"] | QueryPolicyError
  readonly context: C["context"]
  readonly readOnly: ReadOnly extends true ? true : C["readOnly"]
  readonly explain: C["explain"]
}>

export type Guarded<E extends Configurable, ReadOnly extends boolean = false> =
  Restricted<NonNullable<E[typeof Config]["types"]>, ReadOnly>
