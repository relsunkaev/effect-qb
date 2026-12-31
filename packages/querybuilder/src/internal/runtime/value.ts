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

export const LocalDateStringSchema: Schema.Schema<LocalDateString> =
  /*#__PURE__*/ stringSchema("LocalDateString", isValidLocalDateString, localDatePattern)
export const LocalTimeStringSchema: Schema.Schema<LocalTimeString> =
  /*#__PURE__*/ stringSchema("LocalTimeString", isValidLocalTimeString, localTimePattern)
export const OffsetTimeStringSchema: Schema.Schema<OffsetTimeString> =
  /*#__PURE__*/ stringSchema("OffsetTimeString", isValidOffsetTimeString, offsetTimePattern)
export const LocalDateTimeStringSchema: Schema.Schema<LocalDateTimeString> =
  /*#__PURE__*/ stringSchema("LocalDateTimeString", isValidLocalDateTimeString, localDateTimePattern)
export const InstantStringSchema: Schema.Schema<InstantString> =
  /*#__PURE__*/ stringSchema("InstantString", isValidInstantString, instantPattern)

export const YearStringSchema = /*#__PURE__*/ Schema.String.pipe(
  /*#__PURE__*/ Schema.check(/*#__PURE__*/ Schema.isPattern(/^\d{4}$/)),
  /*#__PURE__*/ Schema.brand("YearString")
)

export const BigIntStringSchema: Schema.Schema<BigIntString> =
  /*#__PURE__*/ stringSchema("BigIntString", isCanonicalBigIntString)
export const DecimalStringSchema: Schema.Schema<DecimalString> =
  /*#__PURE__*/ stringSchema("DecimalString", isCanonicalDecimalString)

export const JsonValueSchema: Schema.Schema<JsonValue> = /*#__PURE__*/ Schema.suspend(() =>
  Schema.Union([
    Schema.String,
    Schema.Number.check(Schema.isFinite()),
    Schema.Boolean,
    Schema.Null,
    Schema.Array(JsonValueSchema),
    Schema.Record(Schema.String, JsonValueSchema)
  ])
)

export const JsonPrimitiveSchema: Schema.Schema<JsonPrimitive> = /*#__PURE__*/ Schema.Union([
  Schema.String,
  /*#__PURE__*/ Schema.Number.check(/*#__PURE__*/ Schema.isFinite()),
  Schema.Boolean,
  Schema.Null
])
