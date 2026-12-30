import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { compile, copyParameters, isBoundQuery, isCompiledStatement, toCompileError } from "../compiler.js"
import type { Driver, DriverResult } from "../executor.js"
import { hasWriteCapability, type QueryAnalysis } from "../query/analysis.js"
import type { RenderedQuery, Renderer } from "../renderer.js"
import type { CompiledProjection, DecodeOptions, FlatRow } from "../row-decoder.js"
import type { Configurable } from "./contract.js"
import { explainQuery } from "./explain.js"
import { makeExecutor, type Invocation } from "./runtime.js"

/** A driver can buffer rows or implement a native stream and return mutation metadata. */
type DriverInput<D extends string, E, R> = Driver<D, E, R>["execute"] |
  (Omit<Driver<D, E, R>, "dialect"> & { readonly dialect?: D })

export const driver = <D extends string, E = never, R = never>(
  dialect: D,
  handlers: DriverInput<NoInfer<D>, E, R>
): Driver<D, E, R> => {
  if (typeof handlers === "function") {
    return { dialect, execute: handlers, stream: (query) => Stream.fromIterableEffect(handlers(query)) }
  }
  if (handlers.dialect !== undefined && handlers.dialect !== dialect) {
    throw new TypeError(`Cannot use a ${handlers.dialect} driver as ${dialect}`)
  }
  return {
    dialect,
    execute: (query) => handlers.execute(query),
    stream: (query) => handlers.stream(query),
    ...(handlers.executeResult === undefined ? {} : { executeResult: handlers.executeResult.bind(handlers) })
  }
}

/** Shared dialect-bound driver constructor. */
export interface DialectDriver<D extends string> {
  <E = never, R = never>(handlers: DriverInput<D, E, R>): Driver<D, E, R>
  <E = never, R = never>(dialect: D, handlers: DriverInput<D, E, R>): Driver<D, E, R>
}

export const driverFor = <D extends string>(dialect: D): DialectDriver<D> =>
  <E = never, R = never>(
    ...args: [handlers: DriverInput<D, E, R>] | [dialect: D, handlers: DriverInput<D, E, R>]
  ) => {
    if (args.length === 1) return driver(dialect, args[0])
    if (args[0] !== dialect) throw new TypeError(`Expected a ${dialect} driver`)
    return driver(dialect, args[1])
  }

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
const binder = <D extends string>(renderer: Renderer<D>, driverDialect: string, dialect: D) => {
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
          const template = cached ?? compile(renderer, request, call.analysis())
          if (!cached) cache.set(request, template)
          notify({ stage: "compiled", cached: cached !== undefined })
          bound = template.bind(input)
        }
        if (!forDialect(bound, dialect)) throw new Error("Mismatched bound statement dialect")
        notify({ stage: "bound", parameterCount: bound.params.length })
        return { bound, query: operation === "explain" ? explainQuery(bound, options) : bound }
      },
      catch: toCompileError
    })
  return { bind, cachedAnalysis: (request: object) => cache.get(request)?.analysis }
}

export const driverExecutor = <D extends string, E extends Configurable>(
  renderer: Renderer<D>,
  driver: Driver<D, unknown, unknown>,
  adapter?: Adapter<D>
): E => {
  const dialect = adapter?.dialect ?? renderer.dialect
  const { bind, cachedAnalysis } = binder(renderer, driver.dialect, dialect)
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
