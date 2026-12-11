import type { MysqlErrorDescriptor, MysqlErrorSymbol } from "./catalog.js"
import { MysqlKnownErrorClass, type MysqlKnownErrorArgs } from "./types.js"

type DescriptorFields<Symbol extends MysqlErrorSymbol> = {
  readonly _tag: MysqlErrorDescriptor<Symbol>["tag"]
  readonly category: MysqlErrorDescriptor<Symbol>["category"]
  readonly number: MysqlErrorDescriptor<Symbol>["number"]
  readonly symbol: Symbol
  readonly documentedSqlState: MysqlErrorDescriptor<Symbol>["sqlState"]
  readonly messageTemplate: MysqlErrorDescriptor<Symbol>["messageTemplate"]
}

export type KnownMysqlErrorBySymbol<Symbol extends MysqlErrorSymbol> =
  MysqlKnownErrorClass & (Symbol extends MysqlErrorSymbol ? DescriptorFields<Symbol> : never)

type Constructor = new (args: MysqlKnownErrorArgs) => MysqlKnownErrorClass
const classes = new Map<MysqlErrorSymbol, Constructor>()

export const makeKnownError = (descriptor: MysqlErrorDescriptor, args: MysqlKnownErrorArgs): MysqlKnownErrorClass => {
  let ErrorClass = classes.get(descriptor.symbol)
  if (ErrorClass === undefined) {
    const { symbol, number, category, tag, sqlState, messageTemplate } = descriptor
    ErrorClass = class extends MysqlKnownErrorClass {
      override readonly _tag = tag
      override readonly category = category
      override readonly number = number
      override readonly symbol = symbol
      override readonly documentedSqlState = sqlState
      override readonly messageTemplate = messageTemplate
    }
    Object.defineProperty(ErrorClass, "name", { value: symbol, configurable: true })
    classes.set(symbol, ErrorClass)
  }
  return new ErrorClass(args)
}
