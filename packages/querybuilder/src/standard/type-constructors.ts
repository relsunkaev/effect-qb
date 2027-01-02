import { standardDatatypes as types } from "./datatypes/index.js"

export const custom: typeof types.custom = /*#__PURE__*/ (() => types.custom)()
export const uuid: typeof types.uuid = /*#__PURE__*/ (() => types.uuid)()
export const text: typeof types.text = /*#__PURE__*/ (() => types.text)()
export const varchar: typeof types.varchar = /*#__PURE__*/ (() => types.varchar)()
export const char: typeof types.char = /*#__PURE__*/ (() => types.char)()
export const int: typeof types.int = /*#__PURE__*/ (() => types.int)()
export const integer: typeof types.integer = /*#__PURE__*/ (() => types.integer)()
export const bigint: typeof types.bigint = /*#__PURE__*/ (() => types.bigint)()
export const numeric: typeof types.numeric = /*#__PURE__*/ (() => types.numeric)()
export const decimal: typeof types.decimal = /*#__PURE__*/ (() => types.decimal)()
export const real: typeof types.real = /*#__PURE__*/ (() => types.real)()
export const boolean: typeof types.boolean = /*#__PURE__*/ (() => types.boolean)()
export const date: typeof types.date = /*#__PURE__*/ (() => types.date)()
export const time: typeof types.time = /*#__PURE__*/ (() => types.time)()
export const datetime: typeof types.datetime = /*#__PURE__*/ (() => types.datetime)()
export const timestamp: typeof types.timestamp = /*#__PURE__*/ (() => types.timestamp)()
export const json: typeof types.json = /*#__PURE__*/ (() => types.json)()
export const blob: typeof types.blob = /*#__PURE__*/ (() => types.blob)()

export { driverValueMapping } from "./type.js"
