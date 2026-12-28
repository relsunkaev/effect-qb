import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { compile, isBoundQuery, isCompiledStatement, toCompileError } from "../compiler.js"
import type { Driver, DriverResult } from "../executor.js"
import { hasWriteCapability } from "../query/analysis.js"
import type { RenderedQuery, Renderer } from "../renderer.js"
import { decodeRows, remapRows, type DecodeOptions, type FlatRow } from "../row-decoder.js"
import type { Configurable } from "./contract.js"
import { explainQuery } from "./explain.js"
import { makeExecutor, type Invocation } from "./runtime.js"

/** A driver can buffer rows or implement a native stream and return mutation metadata. */
type DriverInput<D extends string, E, R> = Driver<D, E, R>["execute"] | Omit<Driver<D, E, R>, "dialect">

export const driver = <D extends string, E = never, R = never>(
  dialect: D,
  handlers: DriverInput<D, E, R>
): Driver<D, E, R> => typeof handlers === "function"
  ? { dialect, execute: handlers, stream: (query) => Stream.fromIterableEffect(handlers(query)) }
  : {
      dialect,
      execute: (query) => handlers.execute(query),
      stream: (query) => handlers.stream(query),
      ...(handlers.executeResult === undefined ? {} : { executeResult: handlers.executeResult.bind(handlers) })
    }

/** Shared dialect-bound driver constructor. */
export interface DialectDriver<D extends string> {
  <E = never, R = never>(handlers: DriverInput<D, E, R>): Driver<D, E, R>
  <E = never, R = never>(dialect: D, handlers: DriverInput<D, E, R>): Driver<D, E, R>
}

export const driverFor = <D extends string>(dialect: D): DialectDriver<D> =>
  <E = never, R = never>(
    ...args: [handlers: DriverInput<D, E, R>] | [dialect: D, handlers: DriverInput<D, E, R>]
  ) => driver(dialect, args.length === 1 ? args[0] : args[1])

const isRowDecodeError = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error && error._tag === "RowDecodeError"

interface Adapter<D extends string> {
  readonly decode: DecodeOptions
  readonly normalize: (error: unknown, query: RenderedQuery<unknown, D>, write: boolean) => unknown
}

interface Template<D extends string> {
  readonly bind: (input: unknown) => RenderedQuery<unknown, D>
}

const forDialect = <D extends string>(
  bound: RenderedQuery<unknown, string>, dialect: D
): bound is RenderedQuery<unknown, D> => bound.dialect === dialect

/** Keep bindings local to each execution, even for concurrently reused statements. */
const binder = <D extends string>(renderer: Renderer<D>, driverDialect: string) => {
  const cache = new WeakMap<object, Template<D>>()
  return ({ request, operation, options, input, notify }: Invocation) =>
    Effect.try({
      try: () => {
        if (driverDialect !== renderer.dialect) {
          throw new Error(`Cannot run ${renderer.dialect} SQL on a ${driverDialect} driver`)
        }
        let bound: RenderedQuery<unknown, string>
        if (isBoundQuery(request) || isCompiledStatement(request)) {
          if (request.dialect !== renderer.dialect) {
            throw new Error(`Cannot run a ${request.dialect} statement on ${renderer.dialect}`)
          }
          notify({ stage: "compiled", cached: true })
          bound = isBoundQuery(request) ? request : request.bind(input)
        } else {
          const cached = cache.get(request)
          const template = cached ?? compile(renderer, request)
          if (!cached) cache.set(request, template)
          notify({ stage: "compiled", cached: cached !== undefined })
          bound = template.bind(input)
        }
        if (!forDialect(bound, renderer.dialect)) throw new Error("Mismatched bound statement dialect")
        notify({ stage: "bound", parameterCount: bound.params.length })
        return operation === "explain" ? explainQuery(bound, options) : bound
      },
      catch: toCompileError
    })
}

export const driverExecutor = <D extends string, E extends Configurable>(
  renderer: Renderer<D>,
  driver: Driver<D, unknown, unknown>,
  adapter?: Adapter<D>
): E => {
  const bind = binder(renderer, driver.dialect)
  // The renderer that encoded parameters owns the matching decoder. This may be
  // a different renderer when a compiled or bound statement is passed in.
  const decodeOptions: DecodeOptions = {
    ...(adapter?.decode.driverMode === undefined ? {} : { driverMode: adapter.decode.driverMode }),
    ...(adapter?.decode.reportInput ? { reportInput: true } : {})
  }
  const open = (call: Invocation) => Effect.map(bind(call), (query) => {
    const normalize = (error: unknown) => adapter
      ? adapter.normalize(error, query, hasWriteCapability(call.plan))
      : error
    const decode = (rows: readonly FlatRow[], rowOffset = 0) =>
      Effect.try({
        try: () => adapter
          ? decodeRows(query, call.plan, rows, { ...decodeOptions, rowOffset })
          : remapRows(query, rows),
        catch: (error) => isRowDecodeError(error) ? error : toCompileError(error)
      })
    call.notify({ stage: "executing" })
    return { query, normalize, decode }
  })

  return makeExecutor({
    dialect: renderer.dialect,
    explain: true,
    execute: (call) => Effect.gen(function*() {
      const { query, normalize, decode } = yield* open(call)
      const result = call.operation === "executeResult" && driver.executeResult
        ? driver.executeResult(query)
        : Effect.map(driver.execute(query), (rows): DriverResult => ({ rows }))
      const { rows, ...metadata } = yield* Effect.mapError(result, normalize)
      return { ...metadata, rows: call.operation === "explain" ? rows : yield* decode(rows) }
    }),
    stream: (call) => Stream.unwrap(Effect.map(open(call), ({ query, normalize, decode }) => {
      let offset = 0
      return driver.stream(query).pipe(
        Stream.mapError(normalize),
        Stream.mapArrayEffect((rows) => Effect.map(decode(rows, offset), (decoded) => {
          offset += decoded.length
          return decoded as readonly [unknown, ...unknown[]]
        }))
      )
    }))
  })
}
