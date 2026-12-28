import * as groups from "./catalog-data.js"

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

type DescriptorRows = typeof groups.server & typeof groups.client & typeof groups.global
export type MysqlErrorSymbol = keyof DescriptorRows
type DescriptorRow = readonly [number: string, suffix: string, messageTemplate: string, sqlState?: string]

type Group<Category extends MysqlErrorCategory, Rows extends Readonly<Record<string, DescriptorRow>>> = {
  readonly [Symbol in keyof Rows]: {
    readonly category: Category
    readonly number: Rows[Symbol][0]
    readonly symbol: Symbol
    readonly sqlState: Rows[Symbol]["length"] extends 4
      ? Rows[Symbol][3] : Category extends "server" ? "HY000" : undefined
    readonly tag: `@mysql/${Category}/${Rows[Symbol][1]}`
    readonly messageTemplate: Rows[Symbol][2]
  }
}

type CatalogBySymbol =
  & Group<"client", typeof groups.client>
  & Group<"global", typeof groups.global>
  & Group<"server", typeof groups.server>

export type MysqlErrorDescriptor<Symbol extends MysqlErrorSymbol = MysqlErrorSymbol> = CatalogBySymbol[Symbol]
export type MysqlErrorTag<Symbol extends MysqlErrorSymbol = MysqlErrorSymbol> = CatalogBySymbol[Symbol]["tag"]

type AmbiguousNumbers = typeof ambiguousNumbers
type CatalogTuple<Symbols extends readonly MysqlErrorSymbol[]> = {
  readonly [Index in keyof Symbols]: MysqlErrorDescriptor<Symbols[Index]>
}
type CatalogByNumber = {
  readonly [Symbol in MysqlErrorSymbol as Exclude<DescriptorRows[Symbol][0], keyof AmbiguousNumbers>]:
    readonly [MysqlErrorDescriptor<Symbol>]
} & {
  readonly [Number in keyof AmbiguousNumbers]: CatalogTuple<AmbiguousNumbers[Number]>
}

export type MysqlErrorNumber = DescriptorRows[MysqlErrorSymbol][0]
export type MysqlErrorDescriptorsByNumber<Number extends MysqlErrorNumber = MysqlErrorNumber> = CatalogByNumber[Number]

const descriptor = (
  category: MysqlErrorCategory,
  symbol: string,
  [number, suffix, messageTemplate, sqlState = category === "server" ? "HY000" : undefined]: DescriptorRow
) => ({ category, number, symbol, sqlState, tag: `@mysql/${category}/${suffix}`, messageTemplate })

type RuntimeDescriptor = ReturnType<typeof descriptor>

const indexCatalog = () => {
  const bySymbol: Record<string, RuntimeDescriptor> = {}
  const grouped: Record<string, RuntimeDescriptor[]> = {}
  for (const category of ["client", "global", "server"] as const) {
    const rows: Readonly<Record<string, DescriptorRow>> = groups[category]
    for (const symbol of Object.keys(rows)) {
      const entry = descriptor(category, symbol, rows[symbol]!)
      bySymbol[symbol] = entry
      const matches = grouped[entry.number] ??= []
      matches.push(entry)
    }
  }
  for (const [number, symbols] of Object.entries(ambiguousNumbers)) {
    grouped[number] = symbols.map((symbol) => bySymbol[symbol]!)
  }
  const byNumber = Object.fromEntries(Object.keys(grouped).sort().map((number) => [number, grouped[number]!]))
  return { bySymbol, byNumber }
}

const { bySymbol, byNumber } = indexCatalog()
export const mysqlErrorCatalogBySymbol = bySymbol as unknown as CatalogBySymbol
export const mysqlErrorCatalogByNumber = byNumber as unknown as CatalogByNumber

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
  return Object.hasOwn(byNumber, number)
    ? byNumber[number] as readonly MysqlErrorDescriptor[]
    : undefined
}
