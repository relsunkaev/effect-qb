import type { ParameterError } from "./execution/outcome.js"
import * as Effect from "effect/Effect"
import * as Statement from "../statement.js"
import { assertBound, isParameter, sameParameter, template, type UnboundPlan } from "./parameter.js"
import { inspect, type QueryAnalysis } from "./query/analysis.js"
import { inspectSimple } from "./query/simple-plan.js"
import { assertComplete } from "./query/completeness.js"
import type * as Query from "./query/plan.js"
import * as Requirements from "./query/requirements.js"
import { templateRenderers, type RenderedQuery, type Renderer } from "./renderer.js"
import * as Projection from "./row-decoder.js"
import { compileDriverEncoder, copyParameter } from "./runtime/driver-value-mapping.js"

export class QueryRenderError extends Error {
  readonly _tag = "QueryRenderError"
  constructor(cause: unknown) {
    super("Could not compile SQL query", { cause })
  }
}

export class ParameterEncodingError extends Error {
  readonly _tag = "ParameterEncodingError"
  constructor(
    readonly parameter: string,
    readonly reason: "missing" | "unexpected" | "invalid",
    cause?: unknown
  ) {
    super(`Statement parameter '${parameter}' is ${reason}`, { cause })
  }
}

export type CompileError = QueryRenderError | ParameterEncodingError | Requirements.UnsupportedCapabilityError

export const toCompileError = (cause: unknown): CompileError =>
  cause instanceof QueryRenderError || cause instanceof ParameterEncodingError || Requirements.isUnsupportedCapabilityError(cause)
    ? cause : new QueryRenderError(cause)

const BoundId: unique symbol = Symbol.for("effect-qb/BoundQuery")
const CompiledId: unique symbol = Symbol.for("effect-qb/CompiledStatement")

/** A single invocation. Never reuse this object to bind another input. */
export interface BoundQuery<P extends Query.Plan.Any, D extends string, Parameterized extends boolean = boolean>
  extends RenderedQuery<Query.ResultRow<P>, D> {
  readonly [BoundId]: true
  readonly plan: P & UnboundPlan<Parameterized>
  readonly analysis: QueryAnalysis
  readonly projection: Projection.CompiledProjection<Query.ResultRow<P>>
}

type HasInput<Input> = [Input] extends [void] ? false : true
type Parameterized<Input> = unknown extends Input ? boolean : Input extends void ? false : true
type ParameterNames<Input> = unknown extends Input ? readonly string[]
  : Input extends void ? readonly [] : readonly Statement.InputName<Input>[]
type BindArguments<Input, Supplied extends Input> =
  HasInput<Input> extends true ? [input: Statement.ExactInput<Input, Supplied>] : []

/** Reusable SQL, input encoders and row decoder for a specific renderer. */
export interface CompiledStatement<Input, P extends Query.Plan.Any, D extends string, Count extends number = number> {
  readonly [CompiledId]: true
  readonly dialect: D
  readonly sql: string
  readonly plan: P & UnboundPlan<HasInput<Input>>
  readonly analysis: QueryAnalysis
  readonly projection: Projection.CompiledProjection<Query.ResultRow<P>>
  readonly parameterized: Parameterized<Input>
  readonly parameterNames: ParameterNames<Input>
  /** Includes repeated occurrences and ordinary SQL literals. */
  readonly parameterCount: Count
  readonly bind: <const Supplied extends Input>(...args: BindArguments<Input, Supplied>) => BoundQuery<P, D, HasInput<Input>>
  readonly bindEffect: <const Supplied extends Input>(
    ...args: BindArguments<Input, Supplied>
  ) => Effect.Effect<BoundQuery<P, D, HasInput<Input>>, ParameterError<Input>>
}

export const isBoundQuery = (value: unknown): value is BoundQuery<Query.Plan.Any, string> =>
  typeof value === "object" && value !== null && BoundId in value

export const isCompiledStatement = (value: unknown): value is CompiledStatement<unknown, Query.Plan.Any, string> =>
  typeof value === "object" && value !== null && CompiledId in value

type Source = Query.Plan.Any | Statement.Statement<unknown, Query.Plan.Any>
type PlanOf<S extends Source> = S extends Query.Plan.Any ? Statement.Resolved<S> :
  S extends Statement.Statement<unknown, infer P> ? P : never
// Keep the internal literal constraints at bind time. Statement.InputOf
// exposes only the application-facing parameter values.
type InputOf<S extends Source> = S extends Query.Plan.Any ? void :
  S extends Statement.Statement<infer Input, Query.Plan.Any> ? Input : never
// Resolve the checked plan before comparing the statement wrapper. Leaving
// the conditional inside the property re-expands the resolved row and CTEs.
// Keep the union intact so all possible plans must satisfy the same check.
type Compatible<S extends Source, D extends string> =
  [S] extends [infer P extends Query.Plan.Any] ? Query.DialectCompatiblePlan<P, D>
    : Query.DialectCompatiblePlan<PlanOf<S>, D> extends infer Checked
      ? { readonly plan: Checked }
      : never

type Parameters = Statement.Statement<unknown, Query.Plan.Any>[typeof Statement.TypeId]["parameters"]

interface Slot {
  readonly name: string
  readonly sql: number[]
  readonly json: number[]
  readonly encode: ReturnType<typeof compileDriverEncoder>
}

/** Resolve markers only after SQL assembly. A named input may occur in several positions. */
const compileSlots = (rendered: RenderedQuery<unknown, string>, parameters: Parameters): Slot[] => {
  let slots: Map<string, Slot> | undefined
  for (let index = 0; index < rendered.params.length; index++) {
    const marker = rendered.params[index]
    if (!isParameter(marker)) continue
    const name = marker.name
    const definition = parameters.get(name)
    if (!definition || !sameParameter(definition.marker, marker)) {
      throw new Error(`Unbound statement parameter '${name}'`)
    }
    slots ??= new Map()
    let slot = slots.get(name)
    if (!slot) {
      const { column } = definition
      const { dbType, driverValueMapping, nullable } = column.metadata
      slot = {
        name, sql: [], json: [],
        encode: compileDriverEncoder({
          dialect: rendered.dialect,
          dbType, nullable,
          runtimeSchema: column.schema,
          ...(driverValueMapping && { driverValueMapping }),
          ...(rendered.valueMappings && { valueMappings: rendered.valueMappings })
        })
      }
      slots.set(name, slot)
    }
    const indexes = marker.jsonValue ? slot.json : slot.sql
    indexes.push(index)
  }
  for (const name of parameters.keys()) {
    if (!slots?.has(name)) throw new Error(`Unused statement parameter '${name}'`)
  }
  return slots ? [...slots.values()] : []
}

export const copyParameters = (params: readonly unknown[]): unknown[] => params.map(copyParameter)

const bindParameters = (
  template: readonly unknown[],
  slots: readonly Slot[],
  parameters: Parameters,
  input: unknown
): readonly unknown[] => {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ParameterEncodingError("", "invalid")
  }
  for (const name of Object.keys(input)) {
    if (!parameters.has(name)) throw new ParameterEncodingError(name, "unexpected")
  }
  // Each slot replaces at least one position. Equal counts leave no constants to copy.
  const params = slots.length === template.length ? new Array<unknown>(template.length) : copyParameters(template)
  for (const { name, encode, sql, json } of slots) {
    if (!Object.hasOwn(input, name)) throw new ParameterEncodingError(name, "missing")
    try {
      const encoded = encode((input as Record<string, unknown>)[name], json.length > 0)
      for (const index of sql) params[index] = copyParameter(encoded.sql)
      for (const index of json) params[index] = copyParameter(encoded.json)
    } catch (cause) {
      throw new ParameterEncodingError(name, "invalid", cause)
    }
  }
  return params
}

const empty = /*#__PURE__*/ Object.freeze([] as const)

/** Internal executor entry point. Public callers pass through a dialect-compatible signature. */
export const compile = <D extends string, S extends Source>(
  renderer: Renderer<D>,
  source: S,
  validated?: QueryAnalysis
): CompiledStatement<InputOf<S>, PlanOf<S>, D> => {
  const statement = Statement.isStatement(source) ? source : undefined
  const plan = (statement?.plan ?? source) as PlanOf<S> & UnboundPlan<HasInput<InputOf<S>>>
  const trusted = templateRenderers.get(renderer.render)
  const simple = !validated && !statement && trusted?.simple ? inspectSimple(plan, trusted.simple) : undefined
  const analysis = validated ?? simple?.analysis ?? inspect(plan)
  assertComplete(analysis)
  const rendered = trusted
    ? trusted.render(plan, analysis, simple?.fields) as RenderedQuery<Query.ResultRow<PlanOf<S>>, D>
    : renderer.render<PlanOf<S>>(template<PlanOf<S>>(plan, analysis) as Query.DialectCompatiblePlan<PlanOf<S>, D>)
  const projection = Projection.compileFields(plan, simple?.fields)
  const parameters = statement?.[Statement.TypeId].parameters
  const slots = parameters ? compileSlots(rendered, parameters) : empty
  if (!parameters) assertBound(rendered.params)
  const bind = <Supplied extends InputOf<S>>(
    ...args: BindArguments<InputOf<S>, Supplied>
  ): BoundQuery<PlanOf<S>, D, HasInput<InputOf<S>>> => Object.freeze({
    ...rendered,
    [BoundId]: true as const,
    plan,
    analysis,
    projection,
    params: parameters ? bindParameters(rendered.params, slots, parameters, args[0]) : copyParameters(rendered.params)
  })
  return Object.freeze({
    [CompiledId]: true as const,
    dialect: renderer.dialect,
    sql: rendered.sql,
    plan,
    analysis,
    projection,
    parameterized: (parameters !== undefined) as Parameterized<InputOf<S>>,
    parameterNames: (parameters ? Object.freeze([...parameters.keys()]) : empty) as ParameterNames<InputOf<S>>,
    parameterCount: rendered.params.length,
    bind,
    bindEffect: <Supplied extends InputOf<S>>(...args: BindArguments<InputOf<S>, Supplied>) => Effect.try({
      try: () => bind<Supplied>(...args),
      catch: (cause) => (cause instanceof ParameterEncodingError ? cause : new ParameterEncodingError("", "invalid", cause)) as ParameterError<InputOf<S>>
    })
  })
}

// Named slots may be repeated and ordinary literals also occupy positions.
// Only a renderer with a statically known parameter tuple proves its length.
type ParameterCount<Options> = Options extends [{
  render(...args: never[]): { readonly params: { readonly length: infer Count extends number } }
}] ? Count : number

export const make = <D extends string>(defaultRenderer: Renderer<D>) =>
  <S extends Source, Options extends [renderer?: Renderer<D>] = [renderer?: Renderer<D>]>(
    source: S & NoInfer<Compatible<S, D>>, ...options: Options
  ) => {
    const [renderer = defaultRenderer] = options
    if (renderer.dialect !== defaultRenderer.dialect) throw new Error("Mismatched statement renderer")
    return compile<D, S>(renderer, source) as CompiledStatement<InputOf<S>, PlanOf<S>, D, ParameterCount<Options>>
  }

export const effect = <D extends string>(compiler: ReturnType<typeof make<D>>) =>
  <S extends Source, Options extends [renderer?: Renderer<D>] = [renderer?: Renderer<D>]>(
    source: S & NoInfer<Compatible<S, D>>, ...options: Options
  ) => Effect.try({
    try: () => compiler<S, Options>(source, ...options),
    catch: toCompileError
  })
