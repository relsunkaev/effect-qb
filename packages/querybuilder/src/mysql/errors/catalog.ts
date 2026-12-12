import { descriptors } from "./catalog-data.js"

export const mysqlErrorCategories = {
  server: "server",
  client: "client",
  global: "global"
} as const

export type MysqlErrorCategory = keyof typeof mysqlErrorCategories
export type MysqlCategoryOfSymbol<Symbol extends string> =
  Symbol extends `ER_${string}` ? "server" :
  Symbol extends `CR_${string}` ? "client" :
  Symbol extends `EE_${string}` ? "global" :
  MysqlErrorCategory

const ambiguousNumbers = {
  "MY-011908": ["ER_IB_MSG_83", "ER_IB_ERR_PAGE_DIRTY_AT_SHUTDOWN"],
  "MY-015144": ["ER_IB_MSG_FIL_STATE_MOVED_PREV", "ER_IB_MSG_FIL_STATE_MOVED_PREV_OR_HAS_DATADIR"],
} as const

type DescriptorRows = typeof descriptors
export type MysqlErrorSymbol = keyof DescriptorRows

type CatalogBySymbol = {
  readonly [Symbol in MysqlErrorSymbol]: {
    readonly category: DescriptorRows[Symbol][0]
    readonly number: DescriptorRows[Symbol][1]
    readonly symbol: Symbol
    readonly sqlState: DescriptorRows[Symbol][2]
    readonly tag: DescriptorRows[Symbol][3]
    readonly messageTemplate: DescriptorRows[Symbol][4]
  }
}

export type MysqlErrorDescriptor<Symbol extends MysqlErrorSymbol = MysqlErrorSymbol> = CatalogBySymbol[Symbol]
export type MysqlErrorTag<Symbol extends MysqlErrorSymbol = MysqlErrorSymbol> = DescriptorRows[Symbol][3]

type DescriptorRow = readonly [
  category: MysqlErrorCategory, number: string, sqlState: string | undefined, tag: string, messageTemplate: string
]

const indexBySymbol = (rows: Readonly<Record<string, DescriptorRow>>) => Object.fromEntries(
  Object.entries(rows).map(([symbol, [category, number, sqlState, tag, messageTemplate]]) =>
    [symbol, { category, number, symbol, sqlState, tag, messageTemplate }])
)

const catalogBySymbol = indexBySymbol(descriptors)
export const mysqlErrorCatalogBySymbol = catalogBySymbol as unknown as CatalogBySymbol

type AmbiguousNumbers = typeof ambiguousNumbers
type CatalogTuple<Symbols extends readonly MysqlErrorSymbol[]> = {
  readonly [Index in keyof Symbols]: MysqlErrorDescriptor<Symbols[Index]>
}
type CatalogByNumber = {
  readonly [Symbol in MysqlErrorSymbol as Exclude<DescriptorRows[Symbol][1], keyof AmbiguousNumbers>]:
    readonly [MysqlErrorDescriptor<Symbol>]
} & {
  readonly [Number in keyof AmbiguousNumbers]: CatalogTuple<AmbiguousNumbers[Number]>
}

export type MysqlErrorNumber = DescriptorRows[MysqlErrorSymbol][1]
export type MysqlErrorDescriptorsByNumber<Number extends MysqlErrorNumber = MysqlErrorNumber> = CatalogByNumber[Number]

type RuntimeDescriptor = (typeof catalogBySymbol)[string]

const indexByNumber = (): Readonly<Record<string, readonly RuntimeDescriptor[]>> => {
  const grouped: Record<string, RuntimeDescriptor[]> = {}
  for (const descriptor of Object.values(catalogBySymbol)) {
    (grouped[descriptor.number] ??= []).push(descriptor)
  }
  for (const [number, symbols] of Object.entries(ambiguousNumbers)) {
    grouped[number] = symbols.map((symbol) => catalogBySymbol[symbol]!)
  }
  return Object.fromEntries(Object.keys(grouped).sort().map((number) => [number, grouped[number]!]))
}

const catalogByNumber = indexByNumber()
export const mysqlErrorCatalogByNumber = catalogByNumber as unknown as CatalogByNumber

export const isMysqlErrorSymbol = (value: string): value is MysqlErrorSymbol =>
  Object.hasOwn(mysqlErrorCatalogBySymbol, value)

export const isMysqlErrorNumber = (value: string): value is MysqlErrorNumber =>
  Object.hasOwn(mysqlErrorCatalogByNumber, value)

export const getMysqlErrorDescriptor = <Symbol extends MysqlErrorSymbol>(symbol: Symbol): MysqlErrorDescriptor<Symbol> =>
  mysqlErrorCatalogBySymbol[symbol]

export const findMysqlErrorDescriptorsByNumber = <Number extends MysqlErrorNumber>(
  value: Number
): MysqlErrorDescriptorsByNumber<Number> =>
  mysqlErrorCatalogByNumber[value]

export const findMysqlErrorDescriptorsByNumberLoose = (
  value: string | number
): readonly MysqlErrorDescriptor[] | undefined => {
  const number = String(value)
  return Object.hasOwn(catalogByNumber, number)
    ? catalogByNumber[number] as readonly MysqlErrorDescriptor[]
    : undefined
}
