import * as StdRoot from "effect-qb"
import * as Std from "effect-qb"
import * as Effect from "effect/Effect"

import * as Mysql from "effect-qb/mysql"
import * as Sqlite from "effect-qb/sqlite"

const descriptor = Mysql.Errors.getMysqlErrorDescriptor("ER_DUP_ENTRY")
const descriptorSymbol: "ER_DUP_ENTRY" = descriptor.symbol
const descriptorNumber: Mysql.Errors.MysqlErrorNumber = descriptor.number
const descriptorTag: "@mysql/server/dup-entry" = descriptor.tag
void descriptorSymbol
void descriptorNumber
void descriptorTag

const [firstNumberMatch, secondNumberMatch] = Mysql.Errors.findMysqlErrorDescriptorsByNumber("MY-011908")
const firstNumberSymbol: "ER_IB_MSG_83" = firstNumberMatch.symbol
const secondNumberSymbol: "ER_IB_ERR_PAGE_DIRTY_AT_SHUTDOWN" = secondNumberMatch.symbol
const [onlyNumberMatch] = Mysql.Errors.findMysqlErrorDescriptorsByNumber("1062")
const onlyNumberSymbol: "ER_DUP_ENTRY" = onlyNumberMatch.symbol
const onlyNumberSqlState: "23000" = onlyNumberMatch.sqlState
void [firstNumberSymbol, secondNumberSymbol, onlyNumberSymbol, onlyNumberSqlState]

type ClientError = Mysql.Errors.KnownMysqlErrorBySymbol<"CR_ALREADY_CONNECTED">
const clientSqlState: ClientError["documentedSqlState"] = undefined
// @ts-expect-error the client error has no documented SQLSTATE
const invalidClientSqlState: ClientError["documentedSqlState"] = "HY000"
void [clientSqlState, invalidClientSqlState]

type SymbolErrors = Mysql.Errors.KnownMysqlErrorBySymbol<"ER_DUP_ENTRY" | "CR_ALREADY_CONNECTED" | "EE_BADCLOSE">
const tags: ReadonlyArray<SymbolErrors["_tag"]> = [
  "@mysql/server/dup-entry", "@mysql/client/already-connected", "@mysql/global/badclose"
]
// @ts-expect-error the symbol determines the category, even across a union
const wrongCategory: SymbolErrors["_tag"] = "@mysql/global/dup-entry"
declare const specific: SymbolErrors
if (specific.symbol === "EE_BADCLOSE") {
  const number: "4" = specific.number
  const tag: "@mysql/global/badclose" = specific._tag
  const asClass: Mysql.Errors.MysqlKnownErrorClass = specific
  void [number, tag, asClass]
}
void [tags, wrongCategory]

const normalized = Mysql.Errors.normalizeMysqlDriverError({
  code: "ER_DUP_ENTRY",
  errno: 1062,
  sqlState: "23000",
  sqlMessage: "Duplicate entry 'alice@example.com' for key 'users.email'"
})

if (Mysql.Errors.hasSymbol(normalized, "ER_DUP_ENTRY")) {
  const tag: "@mysql/server/dup-entry" = normalized._tag
  const symbol: "ER_DUP_ENTRY" = normalized.symbol
  const number: "1062" = normalized.number
  void tag
  void symbol
  void number
}

if (Mysql.Errors.hasNumber(normalized, "1062")) {
  const number: "1062" = normalized.number
  void number
}

declare const rawSymbol: { readonly symbol: string }
declare const rawNumber: { readonly errno: number }
if (Mysql.Errors.hasSymbol(rawSymbol, "ER_LOCK_DEADLOCK")) {
  const symbol: "ER_LOCK_DEADLOCK" = rawSymbol.symbol
  // @ts-expect-error a raw symbol match does not add normalized fields
  void rawSymbol.raw
  void symbol
}
if (Mysql.Errors.hasNumber(rawNumber, "1213")) {
  // @ts-expect-error a raw errno match does not add a canonical catalog number
  void rawNumber.number
  if (!("number" in rawNumber)) {
    const errno: 1213 = rawNumber.errno
    void errno
  }
}
if (Sqlite.Errors.hasSymbol(rawSymbol, "SQLITE_BUSY")) {
  const symbol: "SQLITE_BUSY" = rawSymbol.symbol
  // @ts-expect-error a raw symbol match does not add a normalized tag
  void rawSymbol._tag
  void symbol
}
if (Sqlite.Errors.hasNumber(rawNumber, "5")) {
  // @ts-expect-error a raw errno match does not add a canonical catalog number
  void rawNumber.number
  if (!("number" in rawNumber)) {
    const errno: 5 = rawNumber.errno
    void errno
  }
}

const users = Std.Table.make("users", {
  id: Std.Column.uuid().pipe(Std.Column.primaryKey)
})

const plan = StdRoot.Query.select({
  id: users.id
}).pipe(
  StdRoot.Query.from(users)
)

const driver = Mysql.Executor.driver(() =>
  Effect.fail({
    code: "ER_DUP_ENTRY",
    errno: 1062,
    sqlState: "23000",
    sqlMessage: "Duplicate entry '11111111-1111-4111-8111-111111111111' for key 'PRIMARY'"
  }))

const executor = Mysql.Executor.make({ driver })
const execution = executor.execute(plan)
type Capabilities = StdRoot.Query.CapabilitiesOfPlan<typeof plan>
const readCapability: Capabilities = "read"
type QueryError = Mysql.Executor.MysqlQueryError<typeof plan>
type ExecutionError = Effect.Error<typeof execution>
declare const executionError: ExecutionError
declare const queryError: QueryError
void readCapability
void queryError

if ("_tag" in executionError && executionError._tag === "@mysql/unknown/query-requirements") {
  const tag: "@mysql/unknown/query-requirements" = executionError._tag
  const requiredCapabilities: readonly Mysql.Errors.MysqlQueryRequirement[] = executionError.requiredCapabilities
  const actualCapabilities: readonly string[] = executionError.actualCapabilities
  void tag
  void requiredCapabilities
  void actualCapabilities
}
