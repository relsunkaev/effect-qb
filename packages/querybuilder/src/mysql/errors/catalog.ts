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

type NumberedRows = typeof groups.client & typeof groups.global & typeof groups.server
type LogRows = typeof groups.log
type InnodbCodes = typeof groups.innodb
type Rows = NumberedRows & LogRows
export type MysqlErrorSymbol = keyof (Rows & InnodbCodes)

type CategoryOf<S> =
  S extends keyof typeof groups.client ? "client" :
  S extends keyof typeof groups.global ? "global" :
  "server"

type CatalogBySymbol = {
  readonly [S in keyof Rows]: {
    readonly category: CategoryOf<S>
    readonly number: S extends keyof LogRows ? `MY-0${LogRows[S][0]}` : `${Rows[S][0]}`
    readonly symbol: S
    readonly sqlState: Rows[S]["length"] extends 4
      ? Rows[S][3] : CategoryOf<S> extends "server" ? "HY000" : undefined
    readonly tag: `@mysql/${CategoryOf<S>}/${Rows[S][1]}`
    readonly messageTemplate: Rows[S][2]
  }
} & {
  readonly [S in keyof InnodbCodes]: {
    readonly category: "server"
    readonly number: `MY-0${InnodbCodes[S]}`
    readonly symbol: S
    readonly sqlState: "HY000"
    readonly tag: S extends `ER_IB_MSG_${infer Id}` ? `@mysql/server/ib-msg-${Id}` : never
    readonly messageTemplate: "%s"
  }
}

export type MysqlErrorDescriptor<Symbol extends MysqlErrorSymbol = MysqlErrorSymbol> = CatalogBySymbol[Symbol]
export type MysqlErrorTag<Symbol extends MysqlErrorSymbol = MysqlErrorSymbol> = CatalogBySymbol[Symbol]["tag"]

type AmbiguousNumbers = typeof ambiguousNumbers
type CatalogTuple<Symbols extends readonly MysqlErrorSymbol[]> = {
  readonly [Index in keyof Symbols]: MysqlErrorDescriptor<Symbols[Index]>
}

// Keep the key projections direct. A separate distributive conditional per
// entry makes a lookup by number instantiate thousands of unnecessary types.
type CatalogByNumber = {
  readonly [S in keyof NumberedRows as `${NumberedRows[S][0]}`]: readonly [MysqlErrorDescriptor<S>]
} & {
  readonly [S in keyof LogRows as
    `MY-0${LogRows[S][0]}` extends keyof AmbiguousNumbers ? never : `MY-0${LogRows[S][0]}`
  ]: readonly [MysqlErrorDescriptor<S>]
} & {
  readonly [S in keyof InnodbCodes as
    `MY-0${InnodbCodes[S]}` extends keyof AmbiguousNumbers ? never : `MY-0${InnodbCodes[S]}`
  ]: readonly [MysqlErrorDescriptor<S>]
} & {
  readonly [Number in keyof AmbiguousNumbers]: CatalogTuple<AmbiguousNumbers[Number]>
}

export type MysqlErrorNumber =
  | `${NumberedRows[keyof NumberedRows][0]}`
  | `MY-0${LogRows[keyof LogRows][0] | InnodbCodes[keyof InnodbCodes]}`
export type MysqlErrorDescriptorsByNumber<Number extends MysqlErrorNumber = MysqlErrorNumber> = CatalogByNumber[Number]

type DescriptorRow = readonly [code: number, suffix: string, messageTemplate: string, sqlState?: string]

const descriptor = (
  category: MysqlErrorCategory,
  symbol: string,
  number: string,
  suffix: string,
  messageTemplate: string,
  sqlState: string | undefined = category === "server" ? "HY000" : undefined
) => ({ category, number, symbol, sqlState, tag: `@mysql/${category}/${suffix}`, messageTemplate })

type RuntimeDescriptor = ReturnType<typeof descriptor>

// The two public indexes retain their original deterministic enumeration order
// even though the private data is grouped by number format.
const ordered = <T>(entries: Record<string, T>) =>
  Object.fromEntries(Object.keys(entries).sort().map((key) => [key, entries[key]!]))

const indexCatalog = () => {
  const bySymbol: Record<string, RuntimeDescriptor> = {}
  const grouped: Record<string, RuntimeDescriptor[]> = {}
  const add = (entry: RuntimeDescriptor) => {
    bySymbol[entry.symbol] = entry
    const matches = grouped[entry.number] ??= []
    matches.push(entry)
  }
  for (const group of ["client", "global", "server", "log"] as const) {
    const rows: Readonly<Record<string, DescriptorRow>> = groups[group]
    for (const symbol of Object.keys(rows)) {
      const [code, suffix, message, sqlState] = rows[symbol]!
      const category = group === "log" ? "server" : group
      const number = group === "log" ? `MY-0${code}` : String(code)
      add(descriptor(category, symbol, number, suffix, message, sqlState))
    }
  }
  const innodb: Readonly<Record<string, number>> = groups.innodb
  for (const symbol of Object.keys(innodb)) {
    const id = symbol.slice("ER_IB_MSG_".length)
    add(descriptor("server", symbol, `MY-0${innodb[symbol]}`, `ib-msg-${id}`, "%s"))
  }
  for (const [number, symbols] of Object.entries(ambiguousNumbers)) {
    grouped[number] = symbols.map((symbol) => bySymbol[symbol]!)
  }
  return { bySymbol: ordered(bySymbol), byNumber: ordered(grouped) }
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
