import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { QueryRenderError } from "../compiler.js"
import type { ExecutionResult, ExplainOptions } from "../executor.js"
import type * as Query from "../query/plan.js"
import type { FlatRow } from "../row-decoder.js"
import type { Executor } from "./contract.js"
import type { Buffered, DriverTransport, Streaming } from "./outcome.js"
import { makeExecutor } from "./runtime.js"

interface ExecutorBase<Dialect extends string, Error, Context> {
  readonly streaming?: Streaming
  readonly dialect: Dialect
  execute<P extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<P, Dialect>
  ): Effect.Effect<Query.ResultRows<P>, Error, Context>
  executeResult?<P extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<P, Dialect>
  ): Effect.Effect<ExecutionResult<Query.ResultRow<P>>, Error, Context>
  stream<P extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<P, Dialect>
  ): Stream.Stream<Query.ResultRow<P>, Error, Context>
  explain?(plan: Query.Plan.Any, options?: ExplainOptions): Effect.Effect<readonly FlatRow[], Error, Context>
}

/** Adds the standard result/cardinality contract to an executor implementation. */
export const withResultContracts = <
  Dialect extends string,
  Error,
  Context,
  const B extends ExecutorBase<Dialect, Error, Context> = ExecutorBase<Dialect, Error, Context>
>(
  base: ExecutorBase<Dialect, Error, Context> & B
): Executor<Dialect, Error, Context, Error, never, DriverTransport<B, Error>> => {
  // Plan callbacks have no way to receive bound SQL or a statement's input.
  const unsupported = () => new QueryRenderError(new TypeError("Custom executors accept query plans only"))
  return makeExecutor({
    dialect: base.dialect,
    streaming: base.streaming,
    explain: base.explain !== undefined,
    execute({ request, plan, operation, options, notify }) {
      if (request !== plan) return Effect.fail(unsupported())
      notify({ stage: "executing" })
      if (operation === "executeResult" && base.executeResult) return base.executeResult(plan as never)
      const result = operation === "explain" && base.explain ? base.explain(plan, options) : base.execute(plan as never)
      return Effect.map(result, (rows) => ({ rows }))
    },
    stream({ request, plan, notify }) {
      if (request !== plan) return Stream.fail(unsupported())
      notify({ stage: "executing" })
      return base.stream(plan as never)
    }
  })
}

/**
 * Constructs an executor from a dialect and implementation callback.
 */
export const make = <
  Dialect extends string,
  Error = never,
  Context = never
>(
  dialect: Dialect,
  execute: <PlanValue extends Query.Plan.Any>(
    plan: Query.DialectCompatiblePlan<PlanValue, Dialect>
  ) => Effect.Effect<Query.ResultRows<PlanValue>, Error, Context>
): Executor<Dialect, Error, Context, Error, never, Buffered<Error>> => withResultContracts({
  dialect,
  streaming: "buffered",
  execute,
  stream(plan) {
    return Stream.fromIterableEffect(execute(plan))
  }
})
