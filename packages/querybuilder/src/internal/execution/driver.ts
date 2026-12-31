import * as Stream from "effect/Stream"
import type { Driver } from "../executor.js"
import { streamingMode, type Streaming } from "./outcome.js"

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

const driverFor = <D extends string>(dialect: D): DialectDriver<D> =>
  (<E = never, R = never>(
    ...args: [handlers: DriverInput<D, E, R>] | [dialect: D, handlers: DriverInput<D, E, R>]
  ) => {
    if (args.length === 1) return driver(dialect, args[0])
    if (args[0] !== dialect) throw new TypeError(`Expected a ${dialect} driver`)
    return driver(dialect, args[1])
  }) as DialectDriver<D>

export const mysqlDriver = /* @__PURE__ */ driverFor("mysql")
export const postgresDriver = /* @__PURE__ */ driverFor("postgres")
export const sqliteDriver = /* @__PURE__ */ driverFor("sqlite")
