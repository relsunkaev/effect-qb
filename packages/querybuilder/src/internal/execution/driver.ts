import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { compile, copyParameters, isBoundQuery, isCompiledStatement, toCompileError } from "../compiler.js"
import type { Driver, ExecutionResult } from "../executor.js"
import { hasWriteCapability, type QueryAnalysis } from "../query/analysis.js"
import type { RenderedQuery, Renderer } from "../renderer.js"
import type { CompiledProjection, DecodeOptions, FlatRow } from "../row-decoder.js"
import { streamingMode, type Streaming } from "./outcome.js"
import { checkDriverMode, type MappingOptions } from "./value-mappings.js"
import type { Configurable } from "./contract.js"
import { explainRuntime } from "./explain.js"
import { makeExecutor, type Invocation } from "./runtime.js"

/** The renderer that encodes a query also owns the decoder mappings. */
export type RendererOptions<D extends string, M> =
  | { readonly renderer: Renderer<D>; readonly driverMode?: DecodeOptions["driverMode"]; readonly valueMappings?: never }
  | ({ readonly renderer?: undefined } & MappingOptions<D, M>)

export const checkRendererOptions = (options: { readonly renderer?: unknown; readonly valueMappings?: unknown }) => {
  if (options.renderer !== undefined && options.valueMappings !== undefined) {
    throw new TypeError("Configure valueMappings on the explicit renderer")
  }
}

/** A driver can buffer rows or implement a native stream and return mutation metadata. */
export interface StreamDriver<D extends string, E, R> extends Driver<D, E, R> {
  readonly streaming?: Streaming
}
type DriverInput<D extends string, E, R> = Driver<D, E, R>["execute"] |
  (Omit<StreamDriver<D, E, R>, "dialect"> & { readonly dialect?: D })

export function driver<
  D extends string, E = never, R = never, const H extends DriverInput<NoInfer<D>, E, R> = DriverInput<D, E, R>
>(dialect: D, handlers: H & DriverInput<NoInfer<D>, E, R>): Constructed<D, E, R, H>
export function driver<D extends string, E = never, R = never>(
  dialect: D,
  handlers: DriverInput<NoInfer<D>, E, R>
): StreamDriver<D, E, R> {
  if (typeof handlers === "function") {
    return { dialect, streaming: "buffered", execute: handlers, stream: (query) => Stream.fromIterableEffect(handlers(query)) }
  }
  if (handlers.dialect !== undefined && handlers.dialect !== dialect) {
    throw new TypeError(`Cannot use a ${handlers.dialect} driver as ${dialect}`)
  }
  return {
    dialect,
    streaming: streamingMode(handlers.streaming),
    execute: (query) => handlers.execute(query),
    stream: (query) => handlers.stream(query),
    ...(handlers.executeResult === undefined ? {} : { executeResult: handlers.executeResult.bind(handlers) })
  }
}

type Constructed<D extends string, E, R, H> = H extends (...args: any[]) => unknown
  ? Omit<Driver<D, E, R>, "executeResult"> & { readonly streaming: "buffered" }
  : Pick<Driver<D, E, R>, "dialect" | "stream" | "execute"> & Pick<H, Extract<"executeResult" | "streaming", keyof H>>

/** Shared dialect-bound driver constructor. */
export interface DialectDriver<D extends string> {
  <E = never, R = never, const H extends DriverInput<D, E, R> = DriverInput<D, E, R>>(
    handlers: H & DriverInput<D, E, R>
  ): Constructed<D, E, R, H>
  <E = never, R = never, const H extends DriverInput<D, E, R> = DriverInput<D, E, R>>(
    dialect: D, handlers: H & DriverInput<D, E, R>
  ): Constructed<D, E, R, H>
}

export const driverFor = <D extends string>(dialect: D): DialectDriver<D> =>
  (<E = never, R = never>(
    ...args: [handlers: DriverInput<D, E, R>] | [dialect: D, handlers: DriverInput<D, E, R>]
  ) => {
    if (args.length === 1) return driver(dialect, args[0])
    if (args[0] !== dialect) throw new TypeError(`Expected a ${dialect} driver`)
    return driver(dialect, args[1])
  }) as DialectDriver<D>

const isRowDecodeError = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error && error._tag === "RowDecodeError"

interface Adapter<D extends string> {
  readonly dialect: D
  readonly decode: DecodeOptions
  readonly normalize: (error: unknown, query: RenderedQuery<unknown, D>, write: boolean) => unknown
}

interface Binding<D extends string> extends RenderedQuery<unknown, D> {
  readonly analysis: QueryAnalysis
  readonly projection: CompiledProjection<unknown>
}

interface Template<D extends string> {
  readonly analysis: QueryAnalysis
  readonly bind: (input: unknown) => Binding<D>
}

const forDialect = <D extends string>(
  bound: Binding<string>, dialect: D
): bound is Binding<D> => bound.dialect === dialect

/** Keep bindings local to each execution, even for concurrently reused statements. */
const binder = <D extends string>(renderer: Renderer<D>, driverDialect: string, dialect: D, mode: DecodeOptions["driverMode"]) => {
  const cache = new WeakMap<object, Template<D>>()
  const bind = (request: Invocation["request"], input: unknown, call?: Invocation) => {
    if (renderer.dialect !== dialect || driverDialect !== dialect) {
      throw new Error(`Expected a ${dialect} renderer and driver, received ${renderer.dialect} and ${driverDialect}`)
    }
    let bound: Binding<string>
    if (isBoundQuery(request) || isCompiledStatement(request)) {
      if (request.dialect !== dialect) {
        throw new Error(`Cannot run a ${request.dialect} statement on ${dialect}`)
      }
      call?.notify({ stage: "compiled", cached: true })
      // A driver may consume its arguments. A caller-supplied binding can be run again.
      bound = isBoundQuery(request)
        ? Object.freeze({ ...request, params: copyParameters(request.params) })
        : request.bind(input)
    } else {
      const cached = cache.get(request)
      const template = cached ?? compile(renderer, request, call?.analysis())
      if (!cached) cache.set(request, template)
      call?.notify({ stage: "compiled", cached: cached !== undefined })
      bound = template.bind(input)
    }
    if (!forDialect(bound, dialect)) throw new Error("Mismatched bound statement dialect")
    checkDriverMode(bound.valueMappings, dialect, mode)
    call?.notify({ stage: "bound", parameterCount: bound.params.length })
    return bound
  }
  return { bind, cachedAnalysis: (request: object) => cache.get(request)?.analysis }
}

export const driverExecutor = <D extends string, E extends Configurable>(
  renderer: Renderer<D>,
  driver: StreamDriver<D, unknown, unknown>,
  adapter?: Adapter<D>
): E => {
  const dialect = adapter?.dialect ?? renderer.dialect
  const { bind, cachedAnalysis } = binder(renderer, driver.dialect, dialect, adapter?.decode.driverMode)
  // The renderer that encoded parameters owns the matching decoder. This may be
  // a different renderer when a compiled or bound statement is passed in.
  const decodeOptions: DecodeOptions = {
    ...(adapter?.decode.driverMode === undefined ? {} : { driverMode: adapter.decode.driverMode }),
    ...(adapter?.decode.reportInput ? { reportInput: true } : {})
  }
  const decode = (bound: Binding<D>, rows: readonly FlatRow[], offset?: number) => {
    try {
      return Effect.succeed(bound.projection.decodeRows(bound, rows,
        offset === undefined ? decodeOptions : { ...decodeOptions, rowOffset: offset }))
    } catch (error) {
      return Effect.fail(isRowDecodeError(error) ? error : toCompileError(error))
    }
  }

  // Keep binding and the driver call lazy, including when the same Effect
  // runs twice. A throw before the driver returns is separate from a defect
  // inside its Effect or Stream.
  const run = <A>(
    request: Invocation["request"], input: unknown, call: Invocation | undefined,
    invoke: (bound: Binding<D>, query: RenderedQuery<unknown, D>, onError: (error: unknown) => unknown) =>
      Effect.Effect<A, unknown, unknown>
  ) => Effect.suspend(() => {
    let bound: Binding<D>
    let query: RenderedQuery<unknown, D>
    try {
      bound = bind(request, input, call)
      query = call?.operation === "explain" ? explainRuntime(bound, call.options) : bound
    } catch (error) {
      return Effect.fail(toCompileError(error))
    }
    const onError = (error: unknown) => adapter
      ? adapter.normalize(error, query, hasWriteCapability(bound.analysis)) : error
    call?.notify({ stage: "executing" })
    try {
      return invoke(bound, query, onError)
    } catch (error) {
      if (!adapter) throw error
      return Effect.fail(onError(error))
    }
  })

  const read = (bound: Binding<D>, query: RenderedQuery<unknown, D>, onError: (error: unknown) => unknown) =>
    Effect.flatMap(Effect.mapError(driver.execute(query), onError), rows => decode(bound, rows))

  return makeExecutor({
    dialect,
    streaming: driver.streaming,
    explain: true,
    cachedAnalysis,
    executeRows: (request, input) => run(request, input, undefined, read),
    execute: (call) => run<ExecutionResult<unknown>>(call.request, call.input, call, (bound, query, onError) => {
      if (call.operation === "explain") {
        return Effect.map(Effect.mapError(driver.execute(query), onError), rows => ({ rows }))
      }
      if (call.operation === "executeResult" && driver.executeResult) {
        return Effect.flatMap(Effect.mapError(driver.executeResult(query), onError), ({ rows, ...metadata }) =>
          Effect.map(decode(bound, rows), decoded => ({ ...metadata, rows: decoded })))
      }
      return Effect.map(read(bound, query, onError), rows => ({ rows }))
    }),
    stream: (call) => Stream.unwrap(run(call.request, call.input, call, (bound, query, onError) => {
      let offset = 0
      return Effect.succeed(driver.stream(query).pipe(
        Stream.mapError(onError),
        Stream.mapArrayEffect((rows) => Effect.map(decode(bound, rows, offset), (decoded) => {
          offset += decoded.length
          return decoded as readonly [unknown, ...unknown[]]
        }))
      ))
    }))
  })
}
