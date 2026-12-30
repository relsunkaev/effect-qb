import * as Chunk from "effect/Chunk"
import * as Exit from "effect/Exit"
import * as Formatter from "effect/Formatter"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"

import type * as Expression from "./scalar.js"
import {
  applicationProjection, projectionColumns, projectionMetadata, resultOperands,
  type ProjectionColumn, type ProjectionMetadata
} from "./projection-model.js"
import { pathKeyOf, setProjectionPath, validateProjections, type Projection } from "./projections.js"
import { applicationType, nullableType } from "./result-schema.js"
import type * as Query from "./query/plan.js"
import type * as Renderer from "./renderer.js"
import { type DriverValueContext, fromDriverValue, hasDriverDecoder, isJsonDbType } from "./runtime/driver-value-mapping.js"
import { isPrimitiveValue, primitiveTag, runtimeTag } from "./runtime/value.js"
import { isJsonValue } from "./runtime/normalize.js"

export type { ProjectionColumn, ProjectionOrigin } from "./projection-model.js"

/** Flat database row keyed by rendered projection aliases. */
export type FlatRow = Readonly<Record<string, unknown>>
export type DriverMode = "raw" | "normalized"

export interface DecodeOptions {
  readonly driverMode?: DriverMode
  readonly valueMappings?: Expression.DriverValueMappings
  /** Include rejected values in schema issues. For local debugging only. */
  readonly reportInput?: boolean
  /** Number of rows already decoded, for errors reported from streamed chunks. */
  readonly rowOffset?: number
}

export interface CompiledProjection<Row> {
  readonly columns: readonly ProjectionColumn[]
  /** Selected expressions only. Use Query.analyze to include other clauses. */
  readonly metadata: ProjectionMetadata
  /** Validates decoded, nested application rows. */
  readonly schema: Schema.Codec<Row>
  /** Normalize and decode a single driver row. */
  decode(rendered: Renderer.RenderedQuery<Row, string>, row: FlatRow, options?: DecodeOptions): Row
  /** Decode a batch using the given invocation's SQL and parameters for failures. */
  decodeRows(rendered: Renderer.RenderedQuery<Row, string>, rows: readonly FlatRow[], options?: DecodeOptions): readonly Row[]
}

const projections = new WeakMap<Query.Plan.Any, CompiledProjection<unknown>>()

// Resolve parent presence bits first, even when a driver changes column order.
// Missing groups have no application values to normalize or decode.
const presenceOrder = (column: Projection) => column.presence ? column.path.length : Infinity

const isAbsent = (row: Record<string, unknown>, path: readonly string[]): boolean => {
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!
    if (!Object.hasOwn(row, key)) return false
    if (row[key] === null) return true
    row = row[key] as Record<string, unknown>
  }
  return false
}

const assign = (row: Record<string, unknown>, column: Projection, value: unknown) => {
  if (column.presence) setProjectionPath(row, column.path.slice(0, -1), value ? {} : null)
  else setProjectionPath(row, column.path, value)
}

const sameLayout = (layout: readonly Projection[], columns: readonly Projection[]): boolean => {
  if (layout.length !== columns.length) return false
  for (let i = 0; i < layout.length; i++) {
    const { alias, path } = layout[i]!
    const column = columns[i]!
    if (alias !== column.alias || path.length !== column.path.length) return false
    for (let j = 0; j < path.length; j++) if (path[j] !== column.path[j]) return false
  }
  return true
}

/** Compile an immutable plan once. Rendering and driver policy remain invocation-local. */
export const compileProjection = <P extends Query.Plan.Any>(plan: P): CompiledProjection<Query.ResultRow<P>> => {
  const cached = projections.get(plan)
  if (cached) return cached as CompiledProjection<Query.ResultRow<P>>
  const columns = projectionColumns(plan)
  const grouped = columns.some(column => column.presence)
  const application = grouped ? applicationProjection(plan) : undefined
  const decoders = (application?.columns ?? columns).map(compileColumn)
  let byPath: Map<string, ReturnType<typeof compileColumn>> | undefined
  const layouts = new WeakMap<readonly Projection[], readonly BoundColumn[]>()
  const bind = (layout: readonly Projection[]): readonly BoundColumn[] => {
    const existing = layouts.get(layout)
    if (existing) return existing
    // Built-in renderers preserve the validated selection order. Custom layouts
    // can reorder columns and rename aliases, so resolve those by path.
    let bound: BoundColumn[]
    if (sameLayout(layout, columns)) {
      bound = layout.map((projection, i) => ({ projection, decoder: decoders[i]! }))
    } else {
      validateProjections(layout)
      if (layout.length !== columns.length) throw new Error("Rendered projection count does not match selection")
      if (!byPath) {
        byPath = new Map()
        for (const decoder of decoders) byPath.set(pathKeyOf(decoder.column.path), decoder)
      }
      bound = layout.map(projection => {
        const decoder = byPath!.get(pathKeyOf(projection.path))
        if (!decoder) throw new Error(`Rendered projection path '${projection.path.join(".")}' does not exist in the query selection`)
        return { projection, decoder }
      })
    }
    if (grouped) bound.sort((a, b) => presenceOrder(a.decoder.column) - presenceOrder(b.decoder.column))
    layouts.set(layout, bound)
    return bound
  }
  type Row = Query.ResultRow<P>
  let metadata: ProjectionMetadata | undefined
  // Per-column unions lose correlations between fields from the same set arm.
  const correlated = (resultOperands(plan)?.length ?? 0) > 1
  let acceptsRow: ((input: unknown) => boolean) | undefined
  const decode = (
    rendered: Renderer.RenderedQuery<Row>, bound: readonly BoundColumn[],
    row: FlatRow, options: DecodeOptions, index: number
  ) => {
    const value = decodeRow(rendered, bound, row, options, index, grouped)
    if ((correlated || grouped) && bound.length && !(acceptsRow ??= Schema.is(compiled.schema))(value)) {
      throw makeRowDecodeError(rendered, bound[0]!, index, row, "schema",
        new Error(correlated ? "Decoded row does not match any set operand" : "Invalid optional selection"))
    }
    return value
  }
  const compiled: CompiledProjection<Row> = {
    columns,
    get metadata() { return metadata ??= projectionMetadata(columns) },
    get schema() {
      return (application ?? applicationProjection(plan)).schema as Schema.Codec<Row>
    },
    decode(rendered, row, options = {}) {
      return decode(rendered, bind(rendered.projections), row, options, options.rowOffset ?? 0)
    },
    decodeRows(rendered, rows, options = {}) {
      const bound = bind(rendered.projections)
      const offset = options.rowOffset ?? 0
      return rows.map((row, index) => decode(rendered, bound, row, options, offset + index))
    }
  }
  projections.set(plan, Object.freeze(compiled))
  return compiled
}

export const makeRowDecoder = <P extends Query.Plan.Any>(
  rendered: Renderer.RenderedQuery<Query.ResultRow<P>, string>,
  plan: P,
  options: DecodeOptions = {}
): ((row: FlatRow) => Query.ResultRow<P>) => {
  const projection = compileProjection(plan)
  return (row) => projection.decode(rendered, row, options)
}

export const decodeChunk = <P extends Query.Plan.Any>(
  rendered: Renderer.RenderedQuery<Query.ResultRow<P>, string>,
  plan: P,
  rows: Chunk.Chunk<FlatRow>,
  options: DecodeOptions = {}
): Chunk.Chunk<Query.ResultRow<P>> =>
  Chunk.fromIterable(decodeRows(rendered, plan, Chunk.toReadonlyArray(rows), options))

export const decodeRows = <P extends Query.Plan.Any>(
  rendered: Renderer.RenderedQuery<Query.ResultRow<P>, string>,
  plan: P,
  rows: ReadonlyArray<FlatRow>,
  options: DecodeOptions = {}
): ReadonlyArray<Query.ResultRow<P>> => compileProjection(plan).decodeRows(rendered, rows, options)

export const remapRows = <Row>(
  query: Renderer.RenderedQuery<Row, any>,
  rows: ReadonlyArray<FlatRow>
): ReadonlyArray<Row> => {
  const grouped = query.projections.some(column => column.presence)
  const projections = grouped
    ? [...query.projections].sort((a, b) => presenceOrder(a) - presenceOrder(b))
    : query.projections
  return rows.map((row) => {
    const decoded: Record<string, unknown> = {}
    for (const projection of projections) {
      if (Object.hasOwn(row, projection.alias)) {
        if (!grouped || !isAbsent(decoded, projection.path)) assign(decoded, projection, row[projection.alias])
      } else if (projection.presence) {
        throw new Error(`Missing required projection alias '${projection.alias}'`)
      }
    }
    return decoded as Row
  })
}

export interface RowDecodeError {
  readonly _tag: "RowDecodeError"
  readonly message: string
  readonly dialect: string
  readonly query?: {
    readonly sql: string
    readonly params: ReadonlyArray<unknown>
  }
  readonly projection: {
    readonly alias: string
    readonly path: readonly string[]
  }
  readonly dbType: Expression.DbType.Any
  /** Zero-based row index across the query, including preceding streamed chunks. */
  readonly rowIndex: number
  readonly raw: unknown
  readonly normalized?: unknown
  readonly stage: "normalize" | "schema"
  readonly cause: unknown
  readonly schemaError?: {
    readonly message: string
    readonly issue: unknown
    readonly paths?: readonly (readonly PropertyKey[])[]
  }
}

/**
 * Formats projection metadata without rows, SQL, causes, or custom schema messages.
 * Projection names and dialect are caller-supplied metadata, not redacted identifiers.
 * `reportInput: true` includes sensitive diagnostic values; do not use it in shared logs.
 * The original error retains its existing raw fields regardless of this formatter.
 */
export const formatRowDecodeError = (
  error: RowDecodeError,
  options: { readonly reportInput?: boolean } = {}
): string => {
  const summary = `RowDecodeError (${error.dialect}/${error.stage}) at ${JSON.stringify(error.projection.path)}`
  if (options.reportInput !== true) return summary
  const issue = error.schemaError?.issue
  return `${summary}\n${Formatter.format({
    raw: error.raw,
    normalized: error.normalized,
    query: error.query,
    cause: SchemaIssue.isIssue(issue) ? SchemaIssue.makeFormatterDefault()(issue) : error.cause
  })}`
}

const prepareCodec = (codec: Schema.Top) => ({
  accepts: Schema.is(codec),
  decode: Schema.decodeUnknownExit(codec as Schema.Decoder<unknown>)
})
const codecs = new WeakMap<Schema.Top, ReturnType<typeof prepareCodec>>()

const compileColumn = (column: ProjectionColumn) => {
  const { dbType, codec } = column
  const application = applicationType(codec)
  let parser = codecs.get(codec)
  if (!parser) {
    parser = prepareCodec(codec)
    codecs.set(codec, parser)
  }
  const tag = primitiveTag(codec)
  // Only skip transport when this exact codec already proves the driver's
  // normal form. Custom mappings and mismatched inputs use the full decoder.
  const json = isJsonDbType(dbType)
  const direct = !json && !("base" in dbType || "element" in dbType || "fields" in dbType) &&
    !column.driverValueMapping && !dbType.driverValueMapping && column.nullability !== "always" &&
    tag !== undefined && tag === runtimeTag(dbType)
  return {
    direct,
    column,
    json,
    transformed: application.ast !== column.codec.ast,
    parser,
    // An SQL collation can equate different strings. Never return a value
    // outside the narrower application type promised by the query.
    narrowed: column.resultSchema.ast === application.ast ||
      (direct && column.nullability === "maybe" && column.resultSchema === nullableType(application))
      ? undefined : Schema.is(column.resultSchema)
  }
}

interface BoundColumn {
  readonly projection: Projection
  readonly decoder: ReturnType<typeof compileColumn>
}

const decodeRow = <Row>(
  rendered: Renderer.RenderedQuery<Row, string>,
  columns: readonly BoundColumn[],
  row: FlatRow,
  options: DecodeOptions,
  rowIndex: number,
  grouped: boolean
): Row => {
  const decoded: Record<string, unknown> = {}
  for (const column of columns) {
    const { path, alias } = column.projection
    if (!Object.hasOwn(row, alias)) {
      throw makeRowDecodeError(rendered, column, rowIndex, undefined, "schema",
        new Error(`Missing required projection alias '${alias}'`))
    }
    if (grouped && isAbsent(decoded, path)) continue
    const value = decodeValue(rendered, column, rowIndex, row[alias], options)
    if (column.decoder.narrowed && !column.decoder.narrowed(value)) {
      throw makeRowDecodeError(rendered, column, rowIndex, row[alias], "schema",
        new Error("Decoded value does not match the query result schema"), value)
    }
    const key = path[0]!
    if (path.length === 1 && key !== "__proto__" && !column.decoder.column.presence) decoded[key] = value
    else assign(decoded, column.decoder.column, value)
  }
  return decoded as Row
}

const makeRowDecodeError = (
  rendered: Renderer.RenderedQuery<unknown, string>,
  { projection, decoder }: BoundColumn,
  rowIndex: number,
  raw: unknown,
  stage: RowDecodeError["stage"],
  cause: unknown,
  normalized?: unknown
): RowDecodeError => {
  const schemaError = Schema.isSchemaError(cause)
    ? {
        message: cause.message,
        issue: cause.issue,
        paths: SchemaIssue.makeFormatterStandardSchemaV1()(cause.issue).issues.map((issue) =>
          [...projection.path, ...(issue.path ?? []).map((key) => typeof key === "object" ? key.key : key)]
        )
      }
    : undefined
  return {
    _tag: "RowDecodeError",
    message: stage === "normalize"
      ? `Failed to normalize projection '${projection.alias}'`
      : `Failed to decode projection '${projection.alias}' against its runtime schema`,
    dialect: rendered.dialect,
    query: { sql: rendered.sql, params: rendered.params },
    projection: { alias: projection.alias, path: projection.path },
    dbType: decoder.column.dbType,
    rowIndex,
    raw,
    normalized,
    stage,
    cause,
    ...(schemaError === undefined ? {} : { schemaError })
  }
}

const decodeValue = (
  rendered: Renderer.RenderedQuery<unknown, string>,
  bound: BoundColumn,
  rowIndex: number,
  raw: unknown,
  options: DecodeOptions
): unknown => {
  const { column, direct, json, transformed, parser } = bound.decoder
  if (direct && isPrimitiveValue(column.codec, raw) &&
      (options.driverMode === "normalized" || !(options.valueMappings ?? rendered.valueMappings))) {
    return raw
  }
  const { accepts, decode } = parser
  let normalized = raw
  let driver: DriverValueContext | undefined
  if (options.driverMode !== "normalized") {
    try {
      driver = {
        dialect: rendered.dialect,
        dbType: column.dbType,
        runtimeSchema: column.codec,
        driverValueMapping: column.driverValueMapping,
        valueMappings: options.valueMappings ?? rendered.valueMappings
      }
      normalized = fromDriverValue(raw, driver)
    } catch (cause) {
      throw makeRowDecodeError(rendered, bound, rowIndex, raw, "normalize", cause)
    }
  }

  if (normalized === null) {
    if (column.nullability !== "never") return null
    // A non-null JSON column can still contain a JSON null handled by its codec.
    if (!json) {
      throw makeRowDecodeError(rendered, bound, rowIndex, raw, "schema",
        new Error("Received null for a non-null projection"), normalized)
    }
  }
  if (column.nullability === "always") {
    throw makeRowDecodeError(rendered, bound, rowIndex, raw, "schema",
      new Error("Received non-null for an always-null projection"), normalized)
  }
  if (json && !isJsonValue(normalized)) {
    throw makeRowDecodeError(rendered, bound, rowIndex, raw, "schema",
      new Error("Expected a JSON value"), normalized)
  }
  // Encoded and decoded shapes can overlap (for example a string normalization).
  // A type guard alone would silently bypass such a transform on raw driver rows.
  const transformSource = transformed ? driver : undefined
  if (!transformSource && accepts(normalized)) return normalized
  const result = decode(normalized, { reportInput: options.reportInput ?? false })
  if (Exit.isSuccess(result)) return result.value
  // An explicit driver mapping can supply an already-decoded scalar. Raw
  // values must pass the wire codec even when both sides are strings.
  if (transformSource && !json && accepts(normalized) && hasDriverDecoder(transformSource)) return normalized
  const cause = Option.getOrElse(Exit.findErrorOption(result), () => result.cause)
  throw makeRowDecodeError(rendered, bound, rowIndex, raw, "schema", cause, normalized)
}
