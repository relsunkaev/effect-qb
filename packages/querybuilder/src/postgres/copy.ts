import * as Effect from "effect/Effect"
import * as Hex from "effect/encoding/Hex"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import * as Casing from "../internal/casing.js"
import { hasSubtype, isArray, isComposite, isDomain } from "../internal/datatypes/guards.js"
import type { FamilyOfDbType } from "../internal/datatypes/lookup.js"
import { quoteDoubleQuotedIdentifier } from "../internal/dialect.js"
import type { IsUnion, RequiredKeys } from "../internal/query/dsl-source-types.js"
import { readMutationRow } from "../internal/query/mutations.js"
import { compileDriverEncoder } from "../internal/runtime/driver-value-mapping.js"
import * as Table from "../internal/table-state.js"
import type { BulkRows, TargetTable, ValidatedRow } from "./bulk-insert.js"
import { assertValidatedRow } from "./internal/bulk-row.js"
import { validateIdentifier } from "./internal/schema-identifier.js"

/**
 * Opens COPY FROM STDIN on one connection. The sink must drain the input,
 * await server completion and abort COPY on failure or interruption.
 */
export type Driver<A, E = never, R = never> = (sql: string) => Sink.Sink<A, Uint8Array, never, E, R>

export interface CopyError {
  readonly _tag: "CopyError"
  readonly reason: "invalid-configuration" | "invalid-row"
  /** Zero-based position in the entire input stream. */
  readonly rowIndex?: number
  readonly column?: string
  readonly cause: unknown
}

type Fields<T extends TargetTable> = T[typeof Table.TypeId]["fields"]
type Keys<T extends TargetTable> = keyof Table.InsertOf<T> & keyof Fields<T> & string
type Column<T extends TargetTable> = {
  [K in Keys<T>]: Extract<FamilyOfDbType<Fields<T>[K]["metadata"]["dbType"]>,
    "array" | "range" | "multirange" | "record"> extends never ? K : never
}[Keys<T>]

// A single COPY command fixes both the order and the set of columns.
type Distinct<C extends readonly string[]> =
  C extends readonly [infer K extends string, ...infer Tail extends string[]]
    ? true extends IsUnion<K> ? never : K extends Tail[number] ? never : Distinct<Tail>
    : C extends readonly [] ? unknown : never

type Columns<T extends TargetTable, C extends readonly string[]> =
  true extends IsUnion<T> | IsUnion<C> ? never :
    RequiredKeys<Table.InsertOf<T>> extends C[number] ? Distinct<C> : never

type Selection<T extends TargetTable> = readonly [Column<T>, ...Column<T>[]]
interface Options<T extends TargetTable, C extends Selection<T>, A, E, R> {
  readonly columns: C & Columns<T, C>
  readonly driver: Driver<A, E, R>
}

/** Every selected field is required, even if nullable or defaulted. */
export type CopyRow<T extends TargetTable, K extends Keys<T>> = {
  readonly [P in K]-?: Exclude<Table.InsertOf<T>[P], undefined | (P extends keyof Object ? Object[P] : never)>
} & { readonly [P in Exclude<keyof Fields<T>, K>]?: P extends keyof Object ? Object[P] : never }

const quote = (name: string) => {
  if (!name.isWellFormed()) throw new TypeError("Invalid PostgreSQL identifier")
  return quoteDoubleQuotedIdentifier(validateIdentifier(name))
}

const fieldText = (value: unknown, nullable: boolean, binary: boolean): string => {
  if (value === null && nullable) return "\\N"
  if (binary && value instanceof Uint8Array) return "\\\\x" + Hex.encode(value)
  if (typeof value === "boolean" || typeof value === "bigint") return String(value)
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value)
  if (typeof value !== "string") throw new TypeError("Expected a scalar COPY value")
  if (value.includes("\0") || !value.isWellFormed()) throw new TypeError("Invalid PostgreSQL text")
  // Escape the backslash first. This also protects literal \\N and \\. lines.
  return value.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\n", "\\n").replaceAll("\r", "\\r")
}

const prepare = (table: TargetTable, columns: readonly string[]) => {
  const { kind, schemaName, baseName, casing, fields } = table[Table.TypeId]
  if (kind !== "schema" || !Array.isArray(columns) || !columns.length) {
    throw new TypeError("COPY requires a physical table and at least one column")
  }
  const keys = Object.keys(fields)
  const selected = new Set(columns)
  for (const key of keys) {
    const { dbType, nullable, generated, hasDefault } = fields[key]!.metadata
    if (dbType.dialect !== "postgres" && dbType.dialect !== "standard") {
      throw new TypeError("COPY requires a PostgreSQL-compatible table")
    }
    if (!selected.has(key) && !nullable && !generated && !hasDefault) {
      throw new TypeError(`Missing required COPY column '${key}'`)
    }
  }
  const names = new Set<string>()
  const encoders = Array.from(columns, (key: string, index) => {
    if (typeof key !== "string" || !Object.hasOwn(fields, key) || fields[key]!.metadata.generated) {
      throw new TypeError("Expected a writable COPY column")
    }
    const name = quote(Casing.applyCategory(casing, "columns", key))
    if (names.has(name)) throw new TypeError(`Duplicate COPY column '${key}'`)
    names.add(name)
    const { metadata, schema } = fields[key]!
    let db = metadata.dbType
    while (isDomain(db)) db = db.base
    if (isArray(db) || isComposite(db) || hasSubtype(db)) throw new TypeError(`Unsupported COPY column '${key}'`)
    const encode = compileDriverEncoder({ ...metadata, dialect: "postgres", runtimeSchema: schema })
    const binary = db.runtime === "bytes"
    return {
      key,
      prefix: index === 0 ? "" : "\t",
      encode: (value: unknown) => fieldText(encode(value, false).sql, metadata.nullable, binary)
    }
  })
  const schema = schemaName === undefined ? undefined : Casing.applyCategory(casing, "schemas", schemaName)
  const target = (schema === undefined || schema === "public" ? "" : quote(schema) + ".") +
    quote(Casing.applyCategory(casing, "tables", baseName))
  const sql = `copy ${target} (${[...names].join(", ")}) from stdin with (format text, encoding 'UTF8')`
  return { sql, keys, selected, encoders }
}

const encodeChunks = (plan: ReturnType<typeof prepare>, validatedTarget?: TargetTable) => {
  const utf8 = new TextEncoder()
  let rowIndex = 0
  return (rows: readonly Record<string, unknown>[]) => {
    let column: string | undefined
    return Effect.try({
      try: () => {
        let chunk = ""
        for (const row of rows) {
          column = undefined
          if (row === null || typeof row !== "object" || Array.isArray(row)) throw new TypeError("Expected a COPY record")
          if (validatedTarget) assertValidatedRow(row, validatedTarget)
          const values = readMutationRow(row, plan.keys)
          column = Object.keys(values).find(key => !plan.selected.has(key))
          if (column !== undefined) throw new TypeError("Unexpected COPY field")
          for (const entry of plan.encoders) {
            column = entry.key
            const value = values[column]
            if (value === undefined) throw new TypeError("Missing COPY field")
            chunk += entry.prefix + entry.encode(value)
          }
          chunk += "\n"
          rowIndex++
        }
        return [utf8.encode(chunk)] as const
      },
      catch: (cause): CopyError => ({
        _tag: "CopyError", reason: "invalid-row", rowIndex, ...(column === undefined ? {} : { column }), cause
      })
    })
  }
}

/**
 * A PostgreSQL text COPY sink. The driver owns the connection, protocol and
 * transaction. Only one upstream chunk is encoded at a time. Use insertStream
 * to also check the input stream for extra fields at compile time, or
 * require the output of Bulk.validateRows(table) with validated: true.
 */
export const into = <T extends TargetTable, const C extends Selection<T>, A, E, R, const V extends boolean = false>(
  table: T,
  options: Options<T, C, A, E, R> & { readonly validated?: V }
): Sink.Sink<A, true extends V ? ValidatedRow<T, CopyRow<T, C[number]>> : CopyRow<T, C[number]>, never, E | CopyError, R> =>
  Sink.suspend(() => {
    let plan: ReturnType<typeof prepare>
    try {
      plan = prepare(table, options.columns)
    } catch (cause) {
      return Sink.fail<CopyError>({ _tag: "CopyError", reason: "invalid-configuration", cause })
    }
    return Sink.mapInputArrayEffect(options.driver(plan.sql), encodeChunks(plan, options.validated ? table : undefined))
  })

// Infer the stream's actual element type before applying the same distributed
// key check as bulk writes. CopyRow also rules out unselected table fields.
type Checked<T extends TargetTable, Input> =
  readonly Input[] extends BulkRows<T, readonly Input[], keyof Fields<T>> ? unknown : never

/** A reusable stream consumer that preserves the COPY driver's result and requirements. */
export type InsertStream<T extends TargetTable, K extends Keys<T>, A, E, R> =
  <const Input extends CopyRow<T, K>, E2, R2>(
    source: Stream.Stream<Input, E2, R2> & Checked<T, Input>
  ) => Effect.Effect<A, E | CopyError | E2, R | R2>

/** Stream rows through COPY, checking every input variant for extra fields. */
export const insertStream = <T extends TargetTable, const C extends Selection<T>, A, E, R>(
  table: T,
  options: Options<T, C, A, E, R>
): InsertStream<T, C[number], A, E, R> => {
  const sink = into<T, C, A, E, R>(table, options)
  return source => Stream.run(source, sink)
}
