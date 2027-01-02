import * as Chunk from "effect/Chunk"
import * as Equal from "effect/Equal"
import * as Exit from "effect/Exit"
import * as Formatter from "effect/Formatter"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"

import type * as Expression from "./scalar.js"
import {
  applicationProjection, emptyProjection, planProjection, projectionMetadata, hasSetColumns, projectionKey,
  type PlanProjection, type ProjectionColumn, type ProjectionMetadata
} from "./projection-model.js"
import { sameProjection, setProjectionPath, validateProjections, type FlattenedProjection, type Projection } from "./projections.js"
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

/** Compile an immutable plan once. Rendering and driver policy remain invocation-local. */
export const compileProjection = <P extends Query.Plan.Any>(plan: P): CompiledProjection<Query.ResultRow<P>> => {
  return compileFields(plan)
}

export const compileFields = <P extends Query.Plan.Any>(
  plan: P, fields?: readonly FlattenedProjection[]
): CompiledProjection<Query.ResultRow<P>> => {
  const projection = planProjection(plan, fields)
  // A shared empty decoder must never retain the first write or its values.
  projection.compiled ??= compileColumns(projection, projection === emptyProjection ? undefined : plan)
  return projection.compiled as CompiledProjection<Query.ResultRow<P>>
}

const compileColumns = <P extends Query.Plan.Any>(
  { columns, checks }: PlanProjection,
  plan: P | undefined
): CompiledProjection<Query.ResultRow<P>> => {
  const grouped = columns.some(column => column.presence)
  const application = grouped || (plan && hasSetColumns(plan)) ? applicationProjection(plan) : undefined
  const arms = application?.arms
  // With overlapping encodings, the first successful column transform may
  // belong to a different set arm. Compile whole-row alternatives only when
  // the wire and application types differ. SQL transport is shared by all.
  const wire = arms && arms.length > 1 ? new Map(columns.map(c => [projectionKey(c), c])) : undefined
  const alternatives = wire && arms?.some(arm => arm.columns.some(column => {
    const shared = wire.get(projectionKey(column))!
    return (column.codec.ast !== shared.codec.ast || column.nullability !== shared.nullability)
      && applicationType(column.codec).ast !== column.codec.ast
  })) ? arms : undefined
  // Keep ordinary projections flat. Only transformed set arms need multiple
  // layouts, all sharing the same transport and per-row normalization.
  const readers = alternatives?.map(arm => ({
    columns: arm.columns, accepts: Schema.is(arm.schema)
  }))
  type Layout = readonly (readonly BoundColumn[])[]
  let ordered: readonly Projection[] | undefined
  let direct: Layout | undefined
  let paths: readonly Map<string, BoundColumn>[] | undefined
  let layouts: WeakMap<readonly Projection[], Layout> | undefined
  const bind = (layout: readonly Projection[]): Layout => {
    if (direct && layout === ordered) return direct
    const existing = layouts?.get(layout)
    if (existing) return existing
    if (!application) {
      direct ??= [columns.map((column, i) => columnReader(column, checks?.[i]))]
      if (columns.length === layout.length && columns.every((column, i) => sameProjection(column, layout[i]!))) {
        if (plan) ordered = layout
        return direct
      }
    }
    validateProjections(layout)
    if (layout.length !== columns.length) throw new Error("Rendered projection count does not match selection")
    paths ??= (readers ?? [application ?? { columns }]).map(branch => new Map(branch.columns.map((column, i) => {
      const key = projectionKey(column)
      return [key, direct?.[0]?.[i] ?? compileColumn(column, undefined, wire?.get(key))]
    })))
    const bound = paths.map(byPath => {
      const fields = layout.map(projection => {
        const decoder = byPath.get(projectionKey(projection))
        if (!decoder) throw new Error(`Rendered projection path '${projection.path.join(".")}' does not exist in the query selection`)
        return { ...decoder, alias: projection.alias, path: projection.path }
      })
      if (grouped || alternatives) fields.sort((a, b) =>
        presenceOrder(a.column) - presenceOrder(b.column) ||
        (alternatives ? Number(a.transformed) - Number(b.transformed) : 0))
      return fields
    })
    layouts ??= new WeakMap()
    layouts.set(layout, bound)
    return bound
  }
  let acceptsRow: ((input: unknown) => boolean) | undefined
  type Row = Query.ResultRow<P>
  let metadata: ProjectionMetadata | undefined
  const decode = (
    rendered: Renderer.RenderedQuery<Row>, bound: Layout,
    row: FlatRow, options: DecodeOptions, index: number
  ): Row => {
    if (!application) return decodeRow(rendered, bound[0]!, row, options, index, grouped)
    const normalized = alternatives && new Map<string, unknown>()
    let accepted: Row | undefined, failure: unknown
    for (const [i, fields] of bound.entries()) {
      let value: Row
      try {
        value = decodeRow(rendered, fields, row, options, index, grouped, normalized)
        if (fields.length && !(readers?.[i]?.accepts ?? (acceptsRow ??= Schema.is(application.schema)))(value)) {
          throw makeRowDecodeError(rendered, fields[0]!, index, row, "schema",
            new Error(arms ? "Decoded row does not match any set operand" : "Invalid optional selection"))
        }
      } catch (cause) {
        if (!alternatives || (cause as RowDecodeError)?._tag !== "RowDecodeError") throw cause
        failure ??= cause
        continue
      }
      if (accepted !== undefined && !Equal.equals(value, accepted)) {
        throw makeRowDecodeError(rendered, fields[0]!, index, row, "schema",
          new Error("Ambiguous set codecs. Select a distinct tag for each operand"))
      }
      accepted = value
    }
    if (accepted === undefined) throw failure
    return accepted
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
  return Object.freeze(compiled)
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

const compileColumn = (column: ProjectionColumn, check?: (value: unknown) => boolean, transport = column) => {
  const { dbType, codec, path, alias } = column
  const application = applicationType(codec)
  let parser = codecs.get(codec)
  if (!parser) {
    parser = prepareCodec(codec)
    codecs.set(codec, parser)
  }
  const tag = primitiveTag(codec)
  // Only skip transport when this exact codec already proves the driver's
  // normal form. Custom mappings and mismatched inputs use the full decoder.
  const json = isJsonDbType(transport.dbType)
  const direct = transport === column && !json && !("base" in dbType || "element" in dbType || "fields" in dbType) &&
    !column.driverValueMapping && !dbType.driverValueMapping && column.nullability !== "always" &&
    tag !== undefined && tag === runtimeTag(dbType)
  return {
    direct,
    codec,
    path,
    alias,
    column,
    transport,
    json,
    transformed: application.ast !== column.codec.ast,
    parser,
    // An SQL collation can equate different strings. Never return a value
    // outside the narrower application type promised by the query.
    narrowed: direct && check ? check :
      column.resultSchema.ast === application.ast ||
      (direct && column.nullability === "maybe" && column.resultSchema === nullableType(application))
        ? undefined : Schema.is(column.resultSchema)
  }
}

type BoundColumn = ReturnType<typeof compileColumn>

// Only the default transport can share a reader. Predicate checks belong to the plan.
const readersByColumn = new WeakMap<ProjectionColumn, BoundColumn>()
const columnReader = (column: ProjectionColumn, check?: (value: unknown) => boolean) => {
  if (check) return compileColumn(column, check)
  let reader = readersByColumn.get(column)
  if (!reader) {
    reader = compileColumn(column)
    readersByColumn.set(column, reader)
  }
  return reader
}

const decodeRow = <Row>(
  rendered: Renderer.RenderedQuery<Row, string>,
  columns: readonly BoundColumn[],
  row: FlatRow,
  options: DecodeOptions,
  rowIndex: number,
  grouped: boolean,
  normalized?: Map<string, unknown>
): Row => {
  const decoded: Record<string, unknown> = {}
  for (const column of columns) {
    const { path, alias } = column
    if (!Object.hasOwn(row, alias)) {
      throw makeRowDecodeError(rendered, column, rowIndex, undefined, "schema",
        new Error(`Missing required projection alias '${alias}'`))
    }
    if (grouped && isAbsent(decoded, path)) continue
    const raw = row[alias]
    const value = column.direct && isPrimitiveValue(column.codec, raw) &&
      (options.driverMode === "normalized" || !(options.valueMappings ?? rendered.valueMappings))
      ? raw : decodeValue(rendered, column, rowIndex, raw, options, normalized)
    if (column.narrowed && !column.narrowed(value)) {
      throw makeRowDecodeError(rendered, column, rowIndex, row[alias], "schema",
        new Error("Decoded value does not match the query result schema"), value)
    }
    const key = path[0]!
    if (path.length === 1 && key !== "__proto__" && !grouped) decoded[key] = value
    else assign(decoded, column.column, value)
  }
  return decoded as Row
}

const makeRowDecodeError = (
  rendered: Renderer.RenderedQuery<unknown, string>,
  { path, alias, column }: BoundColumn,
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
          [...path, ...(issue.path ?? []).map((key) => typeof key === "object" ? key.key : key)]
        )
      }
    : undefined
  return {
    _tag: "RowDecodeError",
    message: stage === "normalize"
      ? `Failed to normalize projection '${alias}'`
      : `Failed to decode projection '${alias}' against its runtime schema`,
    dialect: rendered.dialect,
    query: { sql: rendered.sql, params: rendered.params },
    projection: { alias, path },
    dbType: column.dbType,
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
  options: DecodeOptions,
  cache?: Map<string, unknown>
): unknown => {
  const { column, transport, json, transformed, parser } = bound
  const { accepts, decode } = parser
  let normalized = raw
  let driver: DriverValueContext | undefined
  const rawDriver = options.driverMode !== "normalized"
  if (rawDriver) {
    try {
      const valueMappings = options.valueMappings ?? rendered.valueMappings
      // Unmapped PostgreSQL and MySQL JSON is already parsed. The application
      // codec still has to run, even if its input and output shapes overlap.
      const nativeJson = json && !cache && rendered.dialect !== "sqlite" && !valueMappings &&
        !transport.driverValueMapping && !("element" in transport.dbType) &&
        !("fromDriver" in (transport.dbType.driverValueMapping ?? {}))
      if (!nativeJson) {
        driver = {
          dialect: rendered.dialect,
          dbType: transport.dbType,
          runtimeSchema: transport.codec,
          driverValueMapping: transport.driverValueMapping,
          valueMappings
        }
        if (cache?.has(bound.alias)) normalized = cache.get(bound.alias)
        else {
          normalized = fromDriverValue(raw, driver)
          cache?.set(bound.alias, normalized)
        }
      }
    } catch (cause) {
      throw makeRowDecodeError(rendered, bound, rowIndex, raw, "normalize", cause)
    }
  }

  const invalid = (message: string) =>
    makeRowDecodeError(rendered, bound, rowIndex, raw, "schema", new Error(message), normalized)
  if (normalized === null) {
    if (column.nullability !== "never") return null
    // A non-null JSON column can still contain a JSON null handled by its codec.
    if (!json) throw invalid("Received null for a non-null projection")
  }
  if (column.nullability === "always") throw invalid("Received non-null for an always-null projection")
  if (json && !isJsonValue(normalized)) throw invalid("Expected a JSON value")
  // Encoded and decoded shapes can overlap (for example a string normalization).
  // A type guard alone would silently bypass such a transform on raw driver rows.
  const transform = transformed && rawDriver
  if (!transform && accepts(normalized)) return normalized
  const result = decode(normalized, { reportInput: options.reportInput ?? false })
  if (Exit.isSuccess(result)) return result.value
  // An explicit driver mapping can supply an already-decoded scalar. Raw
  // values must pass the wire codec even when both sides are strings.
  if (transform && driver && !json && accepts(normalized) && hasDriverDecoder(driver)) return normalized
  const cause = Option.getOrElse(Exit.findErrorOption(result), () => result.cause)
  throw makeRowDecodeError(rendered, bound, rowIndex, raw, "schema", cause, normalized)
}
