import { markDriverError } from "../../internal/execution/driver-error.js"
import type { PostgresErrorTag, PostgresSqlStateCode } from "./catalog.js"
import type { PostgresErrorFields, PostgresQueryContext } from "./fields.js"

/** Raw Postgres-like error object as commonly exposed by client libraries. */
export interface PostgresErrorLike {
  readonly code?: string
  readonly message?: string
  readonly messagePrimary?: string
  readonly schema?: string
  readonly table?: string
  readonly column?: string
  readonly dataType?: string
  readonly constraint?: string
  readonly severity?: string
  readonly severityNonLocalized?: string
  readonly detail?: string
  readonly hint?: string
  readonly position?: string | number
  readonly internalPosition?: string | number
  readonly internalQuery?: string
  readonly where?: string
  readonly file?: string
  readonly line?: string | number
  readonly routine?: string
}

/** Broad known-Postgres error surface used by the normalizer return type. */
export interface PostgresKnownErrorBase extends Error, PostgresErrorFields {
  readonly _tag: PostgresErrorTag<PostgresSqlStateCode>
  readonly code: PostgresSqlStateCode
  readonly condition: string
  readonly classCode: string
  readonly className: string
  readonly message: string
  readonly primaryFields: readonly string[]
  readonly query?: PostgresQueryContext
  readonly raw: PostgresErrorLike
}

/** Shared constructor payload for generated Postgres error classes. */
export type PostgresKnownErrorArgs = Readonly<{
  readonly message: string
  readonly query?: PostgresQueryContext
  readonly raw: PostgresErrorLike
} & PostgresErrorFields>

/** Runtime base class shared by generated Postgres error classes. */
export abstract class PostgresKnownErrorClass extends Error implements PostgresKnownErrorBase {
  abstract readonly _tag: PostgresErrorTag<PostgresSqlStateCode>
  abstract readonly code: PostgresSqlStateCode
  abstract readonly condition: string
  abstract readonly classCode: string
  abstract readonly className: string
  abstract readonly primaryFields: readonly string[]
  declare readonly severity?: string
  declare readonly severityNonLocalized?: string
  declare readonly detail?: string
  declare readonly hint?: string
  declare readonly position?: number
  declare readonly internalPosition?: number
  declare readonly internalQuery?: string
  declare readonly where?: string
  declare readonly schemaName?: string
  declare readonly tableName?: string
  declare readonly columnName?: string
  declare readonly dataTypeName?: string
  declare readonly constraintName?: string
  declare readonly file?: string
  declare readonly line?: number
  declare readonly routine?: string
  declare readonly query?: PostgresQueryContext
  readonly raw

  constructor(args: PostgresKnownErrorArgs) {
    super(args.message)
    markDriverError(this)
    this.name = new.target.name
    if (args.severity !== undefined) this.severity = args.severity
    if (args.severityNonLocalized !== undefined) this.severityNonLocalized = args.severityNonLocalized
    if (args.detail !== undefined) this.detail = args.detail
    if (args.hint !== undefined) this.hint = args.hint
    if (args.position !== undefined) this.position = args.position
    if (args.internalPosition !== undefined) this.internalPosition = args.internalPosition
    if (args.internalQuery !== undefined) this.internalQuery = args.internalQuery
    if (args.where !== undefined) this.where = args.where
    if (args.schemaName !== undefined) this.schemaName = args.schemaName
    if (args.tableName !== undefined) this.tableName = args.tableName
    if (args.columnName !== undefined) this.columnName = args.columnName
    if (args.dataTypeName !== undefined) this.dataTypeName = args.dataTypeName
    if (args.constraintName !== undefined) this.constraintName = args.constraintName
    if (args.file !== undefined) this.file = args.file
    if (args.line !== undefined) this.line = args.line
    if (args.routine !== undefined) this.routine = args.routine
    if (args.query !== undefined) this.query = args.query
    this.raw = args.raw
  }
}
