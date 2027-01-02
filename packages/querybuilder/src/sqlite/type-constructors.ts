import { sqliteDatatypes as types } from "./datatypes/index.js"

export const clob: typeof types.clob = /*#__PURE__*/ (() => types.clob)()
export const double: typeof types.double = /*#__PURE__*/ (() => types.double)()

export { custom, driverValueMapping } from "./type.js"
