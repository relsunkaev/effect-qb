import type * as Brand from "effect/Brand"
import * as Schema from "effect/Schema"

import type { JsonPrimitive, JsonValue } from "../json/types.js"
import {
  instantPattern,
  isCanonicalBigIntString,
  isCanonicalDecimalString,
  isValidInstantString,
  isValidLocalDateString,
  isValidLocalDateTimeString,
  isValidLocalTimeString,
  isValidOffsetTimeString,
  localDatePattern,
  localDateTimePattern,
  localTimePattern,
  offsetTimePattern
} from "./value-validation.js"

export type { JsonPrimitive, JsonValue } from "../json/types.js"

export type LocalDateString = string & Brand.Brand<"LocalDateString">
export type LocalTimeString = string & Brand.Brand<"LocalTimeString">
export type OffsetTimeString = string & Brand.Brand<"OffsetTimeString">
export type LocalDateTimeString = string & Brand.Brand<"LocalDateTimeString">
export type InstantString = string & Brand.Brand<"InstantString">
export type YearString = string & Brand.Brand<"YearString">
export type BigIntString = string & Brand.Brand<"BigIntString">
export type DecimalString = string & Brand.Brand<"DecimalString">

// Reuse driver validation while keeping the pattern as a separate schema check.
const stringSchema = <Name extends string>(
  name: Parameters<typeof Schema.brand<Name>>[0],
  validate: (value: string) => boolean,
  pattern?: RegExp
): Schema.Schema<string & Brand.Brand<Name>> => {
  const base = pattern ? Schema.String.check(Schema.isPattern(pattern)) : Schema.String
  return base.pipe(Schema.check(Schema.makeFilter(validate)), Schema.brand<Name>(name))
}

// Build each schema once, only when a column or runtime lookup needs it.
export const lazySchema = <S extends Schema.Top>(make: () => S) => {
  let cached: S | undefined
  return () => cached ??= make()
}

export const localDateStringSchema: () => Schema.Schema<LocalDateString> =
  /*#__PURE__*/ lazySchema(() => stringSchema("LocalDateString", isValidLocalDateString, localDatePattern))
export const localTimeStringSchema: () => Schema.Schema<LocalTimeString> =
  /*#__PURE__*/ lazySchema(() => stringSchema("LocalTimeString", isValidLocalTimeString, localTimePattern))
export const offsetTimeStringSchema: () => Schema.Schema<OffsetTimeString> =
  /*#__PURE__*/ lazySchema(() => stringSchema("OffsetTimeString", isValidOffsetTimeString, offsetTimePattern))
export const localDateTimeStringSchema: () => Schema.Schema<LocalDateTimeString> =
  /*#__PURE__*/ lazySchema(() => stringSchema("LocalDateTimeString", isValidLocalDateTimeString, localDateTimePattern))
export const instantStringSchema: () => Schema.Schema<InstantString> =
  /*#__PURE__*/ lazySchema(() => stringSchema("InstantString", isValidInstantString, instantPattern))
export const yearStringSchema = /*#__PURE__*/ lazySchema(() =>
  Schema.String.pipe(Schema.check(Schema.isPattern(/^\d{4}$/)), Schema.brand("YearString")))
export const bigIntStringSchema: () => Schema.Schema<BigIntString> =
  /*#__PURE__*/ lazySchema(() => stringSchema("BigIntString", isCanonicalBigIntString))
export const decimalStringSchema: () => Schema.Schema<DecimalString> =
  /*#__PURE__*/ lazySchema(() => stringSchema("DecimalString", isCanonicalDecimalString))

export const jsonValueSchema: () => Schema.Schema<JsonValue> = /*#__PURE__*/ lazySchema(() =>
  Schema.suspend(() =>
    Schema.Union([
      Schema.String,
      Schema.Number.check(Schema.isFinite()),
      Schema.Boolean,
      Schema.Null,
      Schema.Array(jsonValueSchema()),
      Schema.Record(Schema.String, jsonValueSchema())
    ])
  )
)

export const jsonPrimitiveSchema: () => Schema.Schema<JsonPrimitive> = /*#__PURE__*/ lazySchema(() =>
  Schema.Union([Schema.String, Schema.Number.check(Schema.isFinite()), Schema.Boolean, Schema.Null])
)
