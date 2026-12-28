import { Errors } from "effect-qb/mysql"

declare const error: Errors.MysqlKnownErrorBase
declare const catalogTag: Errors.MysqlErrorTag
const knownTag: Errors.MysqlKnownErrorClass["_tag"] = catalogTag
const errorTag: Errors.MysqlErrorTag = error._tag

const server = Errors.getMysqlErrorDescriptor("ER_XPLUGIN_IPv6_AVAILABLE")
const tagOf = <S extends Errors.MysqlErrorSymbol>(symbol: S): Errors.MysqlErrorTag<S> =>
  Errors.getMysqlErrorDescriptor(symbol).tag
const serverTag: "@mysql/server/xplugin-ipv6-available" = tagOf(server.symbol)
const serverState: "HY000" = server.sqlState
const serverMessage: "IPv6 is available" = server.messageTemplate

const warning = Errors.getMysqlErrorDescriptor("WARN_DATA_TRUNCATED")
const warningTag: "@mysql/server/warn-data-truncated" = warning.tag
const warningState: "01000" = warning.sqlState

const globalError = Errors.getMysqlErrorDescriptor("EE_BADCLOSE")
const globalTag: "@mysql/global/badclose" = globalError.tag
const globalState: undefined = globalError.sqlState
// @ts-expect-error client and global tags cannot be interchanged
const wrong: Errors.MysqlErrorTag = "@mysql/client/badclose"

void [knownTag, errorTag, serverTag, serverState, serverMessage, warningTag, warningState, globalTag, globalState, wrong]
