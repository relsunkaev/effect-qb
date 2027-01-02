import { isArray } from "./datatypes/guards.js"
import { applicationProjection, type EncodedOf } from "./projection-model.js"
import type * as Query from "./query/plan.js"
import type { Renderer, RenderedQuery } from "./renderer.js"
import {
  compileProjection, type CompiledProjection, type DecodeOptions, type DriverMode, type FlatRow, type ProjectionColumn
} from "./row-decoder.js"
import { findMapping, isJsonDbType, type DriverValueContext } from "./runtime/driver-value-mapping.js"
import type * as Expression from "./scalar.js"

// SQL names, join bindings and comparison rules play no role in decoding.
type Transport<Db extends Expression.DbType.Any> =
  readonly [Db["dialect"], Db["kind"], Db["family"], Db["runtime"], Db extends { readonly element: infer E } ? E : never]

type Layout<Selection> = Selection extends Expression.Any
  ? readonly [Transport<Expression.DbTypeOf<Selection>>, EncodedOf<Selection>]
  : { readonly [K in keyof Selection]: Layout<Selection[K]> }

type ContractOf<P extends Query.Plan.Any, D, Mode, Identity> =
  readonly [Query.ResultRow<P>, D, Layout<Query.SelectionOfPlan<P>>, Mode, Identity]

declare const ContractId: unique symbol

/** Paths and transport are invariant. Extra columns cannot silently disappear. */
export interface StrictRendered<Row, D extends string, Contract> extends RenderedQuery<Row, D> {
  readonly [ContractId]: (contract: Contract) => Contract
}

type Invocation = Pick<DecodeOptions, "reportInput" | "rowOffset">

export interface StrictProjection<Row, D extends string, Contract>
  extends Pick<CompiledProjection<Row>, "columns" | "metadata" | "schema"> {
  readonly rendered: StrictRendered<Row, D, Contract>
  decode(rendered: StrictRendered<Row, D, Contract>, row: FlatRow, options?: Invocation): Row
  decodeRows(rendered: StrictRendered<Row, D, Contract>, rows: readonly FlatRow[], options?: Invocation): readonly Row[]
}

interface Contract {
  readonly dialect: string
  readonly mode: DriverMode
  readonly identity: symbol | undefined
  readonly paths: ReadonlyMap<string, readonly unknown[]>
}

const contracts = /*#__PURE__*/ new WeakMap<object, Contract>()

// Stored and decoded TypeScript types alone cannot distinguish two schema
// transformations or two driver callbacks. Compare the actual functions
// selected by the mapping resolver, including PostgreSQL array elements.
const signature = (column: ProjectionColumn, rendered: RenderedQuery<unknown>, mode: DriverMode) => {
  const values: unknown[] = [column.codec.ast, column.nullability, column.presence]
  let dbType = column.dbType
  let context: DriverValueContext = {
    dbType, driverValueMapping: column.driverValueMapping, valueMappings: rendered.valueMappings
  }
  for (;;) {
    values.push(dbType.dialect, dbType.kind, dbType.family, dbType.runtime, isJsonDbType(dbType),
      findMapping(context, "selectSql"), findMapping(context, "jsonSelectSql"),
      mode === "raw" ? findMapping(context, "fromDriver") : undefined)
    if (rendered.dialect !== "postgres" || !isArray(dbType)) return values
    dbType = dbType.element
    context = { dbType, valueMappings: rendered.valueMappings }
  }
}

const checkContract = (expected: Contract, rendered: object) => {
  const actual = contracts.get(rendered)
  if (actual === expected) return
  if (!actual || actual.dialect !== expected.dialect || actual.mode !== expected.mode ||
    actual.identity !== expected.identity || actual.paths.size !== expected.paths.size) {
    throw new TypeError("Incompatible projection contract")
  }
  for (const [path, values] of expected.paths) {
    const other = actual.paths.get(path)
    if (!other || other.length !== values.length || values.some((value, index) => value !== other[index])) {
      throw new TypeError(`Incompatible projection contract at ${path}`)
    }
  }
}

/**
 * Render once and bind the projection to its driver contract. A second
 * compiled query may share this decoder when its paths, codecs and mappings
 * match, even with different SQL aliases. Supply a symbol to distinguish
 * application-specific transports whose static types are identical.
 */
export const compileStrict = <
  P extends Query.Plan.Any, D extends string, const Mode extends DriverMode = "raw",
  const Identity extends symbol | undefined = undefined
>(
  plan: P & Query.DialectCompatiblePlan<NoInfer<P>, NoInfer<D>>,
  renderer: Renderer<D>,
  options?: { readonly driverMode?: Mode; readonly identity?: Identity }
): StrictProjection<Query.ResultRow<P>, D, ContractOf<P, D, Mode, Identity>> => {
  type Row = Query.ResultRow<P>
  type Shape = ContractOf<P, D, Mode, Identity>
  const rendered = Object.freeze({ ...renderer.render<P>(plan) }) as StrictRendered<Row, D, Shape>
  const compiled = compileProjection<P>(plan)
  const mode = options?.driverMode ?? "raw"
  // Presence tests can refine the codec inside an optional group.
  const columns = compiled.columns.some(column => column.presence)
    ? applicationProjection(plan).columns : compiled.columns
  const contract: Contract = {
    dialect: rendered.dialect, mode, identity: options?.identity,
    paths: new Map(columns.map(column => [JSON.stringify(column.path), signature(column, rendered, mode)]))
  }
  contracts.set(rendered, contract)
  const decodeOptions = (invocation?: Invocation): DecodeOptions => {
    const { reportInput, rowOffset } = invocation ?? {}
    return { driverMode: mode, reportInput, rowOffset }
  }
  const projection: StrictProjection<Row, D, Shape> = {
    rendered,
    columns: compiled.columns,
    get metadata() { return compiled.metadata },
    get schema() { return compiled.schema },
    decode(query, row, invocation) {
      checkContract(contract, query)
      return compiled.decode(query, row, decodeOptions(invocation))
    },
    decodeRows(query, rows, invocation) {
      checkContract(contract, query)
      return compiled.decodeRows(query, rows, decodeOptions(invocation))
    }
  }
  return Object.freeze(projection)
}
