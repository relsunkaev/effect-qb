import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Pipeable from "effect/Pipeable"
import { isPromise } from "effect/Predicate"
import * as Stream from "effect/Stream"
import { isStatement, type Statement } from "../../statement.js"
import {
  isBoundQuery, isCompiledStatement, toCompileError,
  type BoundQuery, type CompiledStatement
} from "../compiler.js"
import type { ExecutionResult, ExplainOptions } from "../executor.js"
import { inspect, hasWriteCapability, type QueryAnalysis } from "../query/analysis.js"
import { getAst, type Plan } from "../query/plan.js"
import { Config, type Configurable } from "./contract.js"
import { streamingMode, type Streaming } from "./outcome.js"
import type { ExecutionEvent, ExecutionOperation, QueryPolicyError, Settings } from "./options.js"

type Request = Plan.Any | Statement<unknown, Plan.Any> |
  CompiledStatement<unknown, Plan.Any, string> | BoundQuery<Plan.Any, string>

export interface Invocation {
  readonly request: Request
  readonly plan: Plan.Any
  readonly analysis: () => QueryAnalysis
  readonly input: unknown
  readonly operation: ExecutionOperation
  readonly options: ExplainOptions | undefined
  readonly notify: (event: Omit<ExecutionEvent, "dialect" | "operation" | "statement">) => void
}

interface Backend {
  readonly dialect: string
  readonly streaming?: Streaming
  readonly explain: boolean
  readonly cachedAnalysis?: (request: Request) => QueryAnalysis | undefined
  readonly executeRows?: (request: Request, input: unknown) => Effect.Effect<readonly unknown[], unknown, unknown>
  readonly execute: (call: Invocation) => Effect.Effect<ExecutionResult<unknown>, unknown, unknown>
  readonly stream: (call: Invocation) => Stream.Stream<unknown, unknown, unknown>
}

// Observers run independently of the query. Policies must return a synchronous
// boolean, even when an untyped caller supplies an async function.
const ignoreRejection = (result: unknown) => {
  if (isPromise(result)) void result.catch(() => undefined)
}

const start = (
  settings: Settings,
  backend: Backend,
  request: Request,
  operation: ExecutionOperation,
  input?: unknown,
  options?: ExplainOptions
) => {
  const { dialect } = backend
  const artifact = isBoundQuery(request) || isCompiledStatement(request)
  const plan = artifact || isStatement(request) ? request.plan : request
  let report = artifact ? request.analysis : backend.cachedAnalysis?.(request)
  const statement = report?.statement ?? getAst(plan).kind
  const notify: Invocation["notify"] = (event) => {
    for (const observer of settings.observers) {
      try {
        ignoreRejection(observer({ dialect, operation, statement, ...event }))
      } catch {
        // Diagnostic callbacks cannot change an already committed write's outcome.
      }
    }
  }
  const call: Invocation = {
    request, plan, operation, input, options, notify,
    // A policy and the compiler must operate on the same analysis, even on a cache miss.
    analysis: () => report ??= inspect(plan)
  }
  notify({ stage: "start" })
  const requiresRead = operation === "stream" || operation === "explain"
  const validate = !requiresRead && settings.policies.length === 0 ? Effect.void : Effect.try({
    try: () => {
      const analysis = call.analysis()
      const disallowedWrite = requiresRead && hasWriteCapability(analysis)
      for (const policy of settings.policies) {
        const { name } = policy
        try {
          if ("inspect" in policy) {
            const issue = policy.inspect(plan, dialect)
            if (issue === undefined) continue
            return { _tag: "QueryPolicyError", policy: issue, statement } satisfies QueryPolicyError
          }
          const allowed = policy.allow(analysis)
          if (allowed === true) continue
          ignoreRejection(allowed)
          return { _tag: "QueryPolicyError", policy: name, statement } satisfies QueryPolicyError
        } catch (cause) {
          return { _tag: "QueryPolicyError", policy: name, statement, cause } satisfies QueryPolicyError
        }
      }
      if (disallowedWrite) throw new Error(`${operation} requires a read query`)
    },
    catch: toCompileError
  }).pipe(Effect.flatMap((error) => error === undefined ? Effect.void : Effect.fail(error)))

  const finish = (exit: Exit.Exit<unknown, unknown>) => Effect.sync(() => notify({
    stage: Exit.isSuccess(exit) ? "success" : Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure"
  }))
  const trace = settings.spanName === undefined ? undefined : {
    attributes: { "db.system.name": dialect, "db.operation.name": statement, "effect-qb.operation": operation }
  }
  return { call, validate, finish, trace }
}

/** Every effect run or stream subscription owns its bindings, observation and policy checks. */
export const makeExecutor = <E extends Configurable>(
  backend: Backend,
  settings: Settings = { observers: [], policies: [] }
): E => {
  const observed = settings.observers.length > 0
  const direct = !observed && settings.spanName === undefined && settings.policies.length === 0
    ? backend.executeRows : undefined
  const begin = (request: Request, operation: ExecutionOperation, input?: unknown, options?: ExplainOptions) =>
    Effect.try({ try: () => start(settings, backend, request, operation, input, options), catch: toCompileError })
  const execute = (request: Request, operation: ExecutionOperation, input?: unknown, options?: ExplainOptions) =>
    operation === "execute" && direct ? direct(request, input) :
    Effect.flatMap(begin(request, operation, input, options), ({ call, validate, finish, trace }) => {
      const execution = !observed && !trace && validate === Effect.void
        ? backend.execute(call)
        : Effect.flatMap(validate, () => backend.execute(call))
      const run = Effect.map(execution, result => {
        if (observed) call.notify({
          stage: "decoded", rowCount: result.rows.length,
          ...(result.affectedRows === undefined ? {} : { affectedRows: result.affectedRows })
        })
        return operation === "executeResult" ? result : result.rows
      })
      const result = observed ? Effect.onExit(run, finish) : run
      return settings.spanName === undefined ? result : Effect.withSpan(result, settings.spanName, trace)
    })

  const stream = (request: Request, input?: unknown) =>
    Stream.unwrap(Effect.map(begin(request, "stream", input), ({ call, validate, finish, trace }) => {
      const run = Stream.unwrap(Effect.map(validate, () => {
        const rows = backend.stream(call)
        if (!observed) return rows
        let rowCount = 0
        return Stream.mapArray(rows, (chunk) => {
          rowCount += chunk.length
          call.notify({ stage: "decoded", rowCount })
          return chunk
        })
      }))
      const result = observed ? Stream.onExit(run, finish) : run
      return settings.spanName === undefined ? result : Stream.withSpan(result, settings.spanName, trace)
    }))

  return {
    ...Pipeable.Prototype,
    [Config]: { configure: (update: (settings: Settings) => Settings) => makeExecutor(backend, update(settings)) },
    dialect: backend.dialect,
    streaming: streamingMode(backend.streaming),
    execute: (request: Request) => execute(request, "execute"),
    executeResult: (request: Request) => execute(request, "executeResult"),
    ...(backend.explain ? {
      explain: (request: Request, options?: ExplainOptions) => execute(request, "explain", undefined, options)
    } : {}),
    stream: (request: Request) => stream(request),
    prepare: (request: Request) =>
      isStatement(request) || (isCompiledStatement(request) && request.parameterized)
        ? {
            execute: (input: unknown) => execute(request, "execute", input),
            executeResult: (input: unknown) => execute(request, "executeResult", input),
            stream: (input: unknown) => stream(request, input)
          }
        : {
            execute: execute(request, "execute"),
            executeResult: execute(request, "executeResult"),
            stream: stream(request)
          }
  } as unknown as E
}
