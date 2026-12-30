import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { compile, copyParameters, isBoundQuery, isCompiledStatement, toCompileError } from "../compiler.js"
import type { Driver, DriverResult } from "../executor.js"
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
  const bind = (call: Invocation) =>
    Effect.try({
      try: () => {
        const { request, operation, options, input, notify } = call
        if (renderer.dialect !== dialect || driverDialect !== dialect) {
          throw new Error(`Expected a ${dialect} renderer and driver, received ${renderer.dialect} and ${driverDialect}`)
        }
        let bound: Binding<string>
        if (isBoundQuery(request) || isCompiledStatement(request)) {
          if (request.dialect !== dialect) {
            throw new Error(`Cannot run a ${request.dialect} statement on ${dialect}`)
          }
          notify({ stage: "compiled", cached: true })
          // A driver may consume its arguments. A caller-supplied binding can be run again.
          bound = isBoundQuery(request)
            ? Object.freeze({ ...request, params: copyParameters(request.params) })
            : request.bind(input)
        } else {
          const cached = cache.get(request)
          const template = cached ?? compile(renderer, request, call.analysis)
          if (!cached) cache.set(request, template)
          notify({ stage: "compiled", cached: cached !== undefined })
          bound = template.bind(input)
        }
        if (!forDialect(bound, dialect)) throw new Error("Mismatched bound statement dialect")
        checkDriverMode(bound.valueMappings, dialect, mode)
        notify({ stage: "bound", parameterCount: bound.params.length })
        return { bound, query: operation === "explain" ? explainRuntime(bound, options) : bound }
      },
      catch: toCompileError
    })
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
  const open = (call: Invocation) => Effect.map(bind(call), ({ bound, query }) => {
    const normalize = (error: unknown) => adapter
      ? adapter.normalize(error, query, hasWriteCapability(bound.analysis))
      : error
    // A driver can throw before returning its Effect or Stream. Normalize that
    // failure without intercepting defects inside the returned operation.
    const invoke = <A>(make: () => A) => adapter
      ? Effect.try({ try: make, catch: normalize })
      : Effect.sync(make)
    const decode = (rows: readonly FlatRow[], rowOffset = 0) =>
      Effect.try({
        try: () => bound.projection.decodeRows(bound, rows, { ...decodeOptions, rowOffset }),
        catch: (error) => isRowDecodeError(error) ? error : toCompileError(error)
      })
    call.notify({ stage: "executing" })
    return { query, normalize, invoke, decode }
  })

  return makeExecutor({
    dialect,
    streaming: driver.streaming,
    explain: true,
    cachedAnalysis,
    execute: (call) => Effect.gen(function*() {
      const { query, normalize, invoke, decode } = yield* open(call)
      const result = yield* invoke(() => call.operation === "executeResult" && driver.executeResult
        ? driver.executeResult(query)
        : Effect.map(driver.execute(query), (rows): DriverResult => ({ rows })))
      const { rows, ...metadata } = yield* Effect.mapError(result, normalize)
      return { ...metadata, rows: call.operation === "explain" ? rows : yield* decode(rows) }
    }),
    stream: (call) => Stream.unwrap(Effect.gen(function*() {
      const { query, normalize, invoke, decode } = yield* open(call)
      const stream = yield* invoke(() => driver.stream(query))
      let offset = 0
      return stream.pipe(
        Stream.mapError(normalize),
        Stream.mapArrayEffect((rows) => Effect.map(decode(rows, offset), (decoded) => {
          offset += decoded.length
          return decoded as readonly [unknown, ...unknown[]]
        }))
      )
    }))
  })
}
