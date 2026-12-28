import { markDriverError } from "../../internal/execution/driver-error.js"
import type * as groups from "./catalog-data.js"
import type { MysqlErrorNumber, MysqlErrorSymbol } from "./catalog.js"
import type { MysqlErrorFields, MysqlQueryContext } from "./fields.js"

/** Raw MySQL-like error shape as commonly exposed by client libraries. */
export interface MysqlErrorLike {
  readonly code?: string
  readonly errno?: string | number
  readonly sqlState?: string
  readonly sqlMessage?: string
  readonly message?: string
  readonly fatal?: boolean
  readonly sql?: string
  readonly syscall?: string
  readonly address?: string
  readonly port?: string | number
  readonly hostname?: string
}

// A guard for one symbol shouldn't instantiate thousands of unrelated descriptors.
type KnownErrorTag =
  | `@mysql/client/${(typeof groups.client)[keyof typeof groups.client][1]}`
  | `@mysql/global/${(typeof groups.global)[keyof typeof groups.global][1]}`
  | `@mysql/server/${(typeof groups.server)[keyof typeof groups.server][1]}`

/** Broad known-MySQL error surface used by the normalizer return type. */
export interface MysqlKnownErrorBase extends Error, MysqlErrorFields {
  readonly _tag: KnownErrorTag
  readonly category: "server" | "client" | "global"
  readonly number: MysqlErrorNumber
  readonly symbol: MysqlErrorSymbol
  readonly documentedSqlState?: string | undefined
  readonly messageTemplate: string
  readonly message: string
  readonly query?: MysqlQueryContext
  readonly raw: MysqlErrorLike
}

/** Shared constructor payload for generated MySQL error classes. */
export type MysqlKnownErrorArgs = Readonly<{
  readonly message: string
  readonly query?: MysqlQueryContext
  readonly raw: MysqlErrorLike
} & MysqlErrorFields>

/** Runtime base class shared by generated MySQL error classes. */
export abstract class MysqlKnownErrorClass extends Error implements MysqlKnownErrorBase {
  abstract readonly _tag: KnownErrorTag
  abstract readonly category: "server" | "client" | "global"
  abstract readonly number: MysqlErrorNumber
  abstract readonly symbol: MysqlErrorSymbol
  abstract readonly documentedSqlState?: string | undefined
  abstract readonly messageTemplate: string
  declare readonly errno?: number
  declare readonly sqlState?: string
  declare readonly sqlMessage?: string
  declare readonly fatal?: boolean
  declare readonly sql?: string
  declare readonly syscall?: string
  declare readonly address?: string
  declare readonly port?: number
  declare readonly hostname?: string
  declare readonly query?: MysqlQueryContext
  readonly raw

  constructor(args: MysqlKnownErrorArgs) {
    super(args.message)
    markDriverError(this)
    this.name = new.target.name
    if (args.errno !== undefined) this.errno = args.errno
    if (args.sqlState !== undefined) this.sqlState = args.sqlState
    if (args.sqlMessage !== undefined) this.sqlMessage = args.sqlMessage
    if (args.fatal !== undefined) this.fatal = args.fatal
    if (args.sql !== undefined) this.sql = args.sql
    if (args.syscall !== undefined) this.syscall = args.syscall
    if (args.address !== undefined) this.address = args.address
    if (args.port !== undefined) this.port = args.port
    if (args.hostname !== undefined) this.hostname = args.hostname
    if (args.query !== undefined) this.query = args.query
    this.raw = args.raw
  }
}
